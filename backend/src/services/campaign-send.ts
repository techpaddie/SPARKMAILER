import { prisma } from '../utils/prisma';
import { addEmailJob } from '../queue/email.queue';
import { smtpRotationService } from './smtp-rotation.service';
import { licenseService } from './license.service';
import { publishCampaignTouch } from '../realtime/publisher';
import { resolveCampaignMessage, type BodyFormat } from './email-body';
import { findProcessedEmails } from './campaign-recipients';
import { clearProviderExhaustedSends, PROVIDER_EXHAUSTED_COUNT } from './smtp-send-limit';
import { env } from '../config';

type CampaignMetadata = {
  htmlContent?: string;
  bodyFormat?: BodyFormat;
  replyTo?: string;
  attachments?: { filename: string; contentType: string; content: string }[];
  pauseReason?: string;
  pauseDetail?: string;
  limitSmtpServerId?: string;
};

const SENDABLE_STATUSES = ['DRAFT', 'QUEUED', 'PAUSED'] as const;
type SendableStatus = (typeof SENDABLE_STATUSES)[number];

export class CampaignSendError extends Error {
  constructor(
    message: string,
    readonly statusCode: number
  ) {
    super(message);
  }
}

function asMetadata(value: unknown): CampaignMetadata {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...(value as CampaignMetadata) };
  return {};
}

function withoutPause(metadata: CampaignMetadata): CampaignMetadata {
  const next = { ...metadata };
  delete next.pauseReason;
  delete next.pauseDetail;
  delete next.limitSmtpServerId;
  return next;
}

export async function pauseCampaignForSmtpOutage(campaignId: string, detail: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) return;
  if (campaign.status !== 'SENDING' && campaign.status !== 'QUEUED') return;

  const metadata = asMetadata(campaign.metadata);
  if (metadata.pauseReason === 'smtp-limit') return;
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: 'PAUSED',
      metadata: {
        ...metadata,
        pauseReason: 'smtp',
        pauseDetail: detail.slice(0, 500),
      },
    },
  });
  publishCampaignTouch(campaign.userId, campaignId);
  console.warn(`[Campaign] Paused ${campaignId} until SMTP is available: ${detail}`);
}

export async function pauseCampaignForSendLimit(campaignId: string, detail: string, smtpServerId: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) return;
  if (campaign.status !== 'SENDING' && campaign.status !== 'QUEUED') return;

  const metadata = asMetadata(campaign.metadata);
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: 'PAUSED',
      metadata: {
        ...metadata,
        pauseReason: 'smtp-limit',
        pauseDetail: detail.slice(0, 500),
        limitSmtpServerId: smtpServerId,
      },
    },
  });
  publishCampaignTouch(campaign.userId, campaignId);
  console.warn(`[Campaign] Paused ${campaignId} at SMTP send limit: ${detail}`);
}

async function quotaAllows(userId: string, mode: 'start' | 'resume'): Promise<boolean> {
  if (env.SKIP_QUOTA_CHECK) return true;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, licenseId: true },
  });
  if (!user?.licenseId || user.role === 'ADMIN') return true;
  const quota = await licenseService.checkQuota(userId, user.licenseId);
  if (!quota.canSendEmails) return false;
  return mode === 'resume' || quota.canCreateCampaign;
}

/**
 * Queue only recipients still waiting. Addresses already sent, failed, or bounced are marked skipped.
 * Returns queued: 0 when there is nothing left to send.
 */
export async function dispatchCampaignSend(input: {
  campaignId: string;
  userId: string;
  allowedStatuses: SendableStatus[];
  countUsage: boolean;
  smtpServerId?: string;
}): Promise<{ queued: number; skipped: number }> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: input.campaignId, userId: input.userId },
    include: { template: true },
  });
  if (!campaign) throw new CampaignSendError('Campaign not found', 404);
  if (!input.allowedStatuses.includes(campaign.status as SendableStatus)) {
    throw new CampaignSendError('Campaign cannot be started', 400);
  }

  if (campaign.status === 'PAUSED') {
    await clearProviderExhaustedSends(campaign.id);
  }

  const active = await smtpRotationService.getActiveBulkServers(input.userId);
  if (active.length === 0) {
    throw new CampaignSendError(
      'No SMTP servers are available for campaign sending. Turn on an SMTP server and enable “Use in campaigns”.',
      400
    );
  }
  const healthy = active.filter((server) => server.healthScore >= 30);
  const pool = healthy.length > 0 ? healthy : active;
  const chosen = input.smtpServerId ? active.find((server) => server.id === input.smtpServerId) : undefined;
  if (input.smtpServerId && !chosen) {
    throw new CampaignSendError('That SMTP server is not available. It must be active and enabled for campaigns.', 400);
  }
  if (chosen) {
    const used = await prisma.$queryRaw<{ sentCount: number }[]>`
      SELECT "sentCount" FROM "CampaignSmtpSend"
      WHERE "campaignId" = ${campaign.id} AND "smtpServerId" = ${chosen.id}
    `;
    const sentCount = used[0]?.sentCount ?? 0;
    const atConfiguredCap = chosen.maxSendsPerCampaign > 0 && sentCount >= chosen.maxSendsPerCampaign;
    const providerRefused = sentCount >= PROVIDER_EXHAUSTED_COUNT;
    if (atConfiguredCap || providerRefused) {
      throw new CampaignSendError(
        'That SMTP server has already reached its send limit for this campaign. Raise the limit or pick another server.',
        400
      );
    }
  }
  const primary = chosen ?? smtpRotationService.selectSmtp(pool);
  if (!primary) throw new CampaignSendError('Could not select an SMTP server for this campaign.', 400);

  const claimed = await prisma.campaign.updateMany({
    where: { id: campaign.id, userId: input.userId, status: campaign.status },
    data: { status: 'QUEUED', smtpServerId: primary.id },
  });
  if (claimed.count === 0) throw new CampaignSendError('Campaign cannot be started', 400);

  let queuedCount = 0;
  try {
    const pending = await prisma.campaignRecipient.findMany({
      where: { campaignId: campaign.id, status: 'PENDING' },
      include: { contact: true },
    });
    const processed = await findProcessedEmails(
      input.userId,
      pending.map((recipient) => recipient.contact.email)
    );
    const ready = pending.filter((recipient) => !processed.has(recipient.contact.email.trim().toLowerCase()));
    const alreadyDone = pending.filter((recipient) => processed.has(recipient.contact.email.trim().toLowerCase()));

    if (alreadyDone.length > 0) {
      await prisma.campaignRecipient.updateMany({
        where: { id: { in: alreadyDone.map((recipient) => recipient.id) } },
        data: { status: 'SKIPPED', error: 'Already sent or failed' },
      });
    }

    const peers = pool.filter((server) => server.fromEmail.toLowerCase() === primary.fromEmail.toLowerCase());
    const sender = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { smtpLimitMode: true },
    });
    const rotateOnLimit = sender?.smtpLimitMode === 'rotate';
    // A chosen server stays pinned until it hits its cap. Automatic rotation may then use any other account.
    const useDistributedRotation = !input.smtpServerId && (rotateOnLimit || peers.length > 1);
    const metadata = asMetadata(campaign.metadata);
    const message = resolveCampaignMessage({
      customBody: metadata.htmlContent,
      bodyFormat: metadata.bodyFormat,
      templateHtml: campaign.template?.htmlContent,
    });
    const replyTo = metadata.replyTo?.trim() || primary.fromEmail;
    const attachments = metadata.attachments?.length ? metadata.attachments : undefined;

    for (const recipient of ready) {
      await addEmailJob({
        campaignId: campaign.id,
        recipientId: recipient.id,
        contactId: recipient.contactId,
        email: recipient.contact.email,
        subject: campaign.subject,
        html: message.html,
        text: message.text,
        fromEmail: primary.fromEmail,
        fromName: primary.fromName ?? undefined,
        replyTo,
        userId: input.userId,
        smtpServerId: useDistributedRotation ? undefined : primary.id,
        attachments,
      });
      queuedCount += 1;
    }

    const finished = queuedCount === 0;
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        status: finished ? 'COMPLETED' : 'SENDING',
        smtpServerId: primary.id,
        startedAt: campaign.startedAt ?? new Date(),
        completedAt: finished ? new Date() : null,
        metadata: withoutPause(metadata),
      },
    });

    if (input.countUsage && queuedCount > 0) {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { licenseId: true },
      });
      if (user?.licenseId) await licenseService.incrementCampaignUsage(input.userId, user.licenseId);
    }

    publishCampaignTouch(input.userId, campaign.id);
    return { queued: queuedCount, skipped: alreadyDone.length };
  } catch (err) {
    if (queuedCount > 0) {
      await prisma.campaign.updateMany({
        where: { id: campaign.id, status: 'QUEUED' },
        data: { status: 'SENDING', startedAt: campaign.startedAt ?? new Date() },
      });
      publishCampaignTouch(input.userId, campaign.id);
    } else {
      await prisma.campaign.updateMany({
        where: { id: campaign.id, status: 'QUEUED' },
        data: { status: campaign.status },
      });
    }
    throw err;
  }
}

/** Continue campaigns that stopped because every SMTP server was unavailable. */
export async function resumeSmtpPausedCampaigns(userId: string): Promise<number> {
  const pool = await smtpRotationService.getBulkRotationPool(userId);
  if (pool.length === 0) return 0;
  if (!(await quotaAllows(userId, 'resume'))) return 0;

  const paused = await prisma.campaign.findMany({
    where: { userId, status: 'PAUSED' },
    select: { id: true, metadata: true },
  });

  let resumed = 0;
  for (const campaign of paused) {
    if (asMetadata(campaign.metadata).pauseReason !== 'smtp') continue;
    try {
      const result = await dispatchCampaignSend({
        campaignId: campaign.id,
        userId,
        allowedStatuses: ['PAUSED'],
        countUsage: false,
      });
      if (result.queued > 0 || result.skipped > 0) resumed += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[Campaign] Could not resume ${campaign.id} after SMTP reactivation: ${message}`);
    }
  }
  return resumed;
}

/** Start drafts whose scheduled time has arrived. */
export async function startDueCampaigns(): Promise<number> {
  const due = await prisma.campaign.findMany({
    where: { status: 'DRAFT', scheduledAt: { lte: new Date() } },
    select: { id: true, userId: true },
    orderBy: { scheduledAt: 'asc' },
    take: 20,
  });

  let started = 0;
  for (const campaign of due) {
    if (!(await quotaAllows(campaign.userId, 'start'))) continue;
    try {
      const result = await dispatchCampaignSend({
        campaignId: campaign.id,
        userId: campaign.userId,
        allowedStatuses: ['DRAFT'],
        countUsage: true,
      });
      if (result.queued > 0) started += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[Campaign] Scheduled campaign ${campaign.id} is waiting: ${message}`);
    }
  }
  return started;
}
