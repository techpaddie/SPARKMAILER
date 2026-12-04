import 'dotenv/config';
import { Worker, Job, UnrecoverableError } from 'bullmq';
import { env } from '../config';
import { prisma } from '../utils/prisma';
import { smtpRotationService, type SmtpConfig } from '../services/smtp-rotation.service';
import { acquireSmtpMinuteSlot } from '../services/smtp-send-throttle.service';
import type { EmailJobData } from '../queue/email.queue';
import { QUEUE_NAMES } from '../config/constants';
import { licenseService } from '../services/license.service';
import { buildProtectiveHeaders, sanitizeMailSubject } from '../services/email-headers.service';
import {
  acquirePooledSmtpTransport,
  invalidatePooledSmtpTransport,
  startSmtpTransportIdleSweep,
} from '../services/smtp-pooled-transport.service';
import { publishCampaignTouch } from '../realtime/publisher';
import { classifySmtpFailure, isSmtpAccountSendLimit, isSmtpAuthenticationFailure } from '../services/smtp-outcome';
import { applyNativeTracking, buildTrackingLinks } from '../services/email-tracking-html';
import { htmlToPlainText, looksLikeHtml, plainTextToEmailHtml } from '../services/email-body';
import { buildTrackingBaseUrl } from '../services/email-headers.service';
import { ensureSmtpSchema } from '../utils/ensure-smtp-schema';
import { ensureListSchema } from '../utils/ensure-list-schema';
import { pauseCampaignForSendLimit, pauseCampaignForSmtpOutage, startDueCampaigns } from '../services/campaign-send';
import { claimCampaignSmtpSend, exhaustCampaignSmtpSend, releaseCampaignSmtpSend } from '../services/smtp-send-limit';
import { recycleContact, recycleProcessedContacts } from '../services/recycle-list';

const connection = {
  host: new URL(env.REDIS_URL).hostname,
  port: parseInt(new URL(env.REDIS_URL).port || '6379', 10),
  maxRetriesPerRequest: null,
};

const BATCH_DELAY_MS = 1000 / (env.SEND_RATE_PER_SECOND || 10);
const MAX_SMTP_FAILOVERS = Math.max(1, Math.min(8, env.SMTP_MAX_FAILOVERS_PER_JOB));

function emailDomain(address: string): string | undefined {
  return address.split('@')[1]?.toLowerCase();
}

/** Recipient rows in a terminal state count toward campaign completion. */
const TERMINAL_RECIPIENT_STATUSES = ['SENT', 'FAILED', 'SKIPPED', 'BOUNCED'] as const;

async function maybeCompleteCampaign(campaignId: string) {
  const c = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { totalRecipients: true, status: true },
  });
  if (!c || c.totalRecipients === 0) return;
  if (c.status !== 'SENDING' && c.status !== 'QUEUED') return;

  const doneCount = await prisma.campaignRecipient.count({
    where: { campaignId, status: { in: [...TERMINAL_RECIPIENT_STATUSES] } },
  });
  if (doneCount >= c.totalRecipients) {
    await prisma.campaign.update({
      where: { id: campaignId },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
  }
}

/** Provider limits new SMTP AUTH attempts per client IP (burst of new connections triggers 450). */
function isSmtpAuthCommandRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /too many auth commands/i.test(msg) || /\b450\b[\s\S]{0,80}auth commands/i.test(msg) || /4\.7\.1[\s\S]{0,40}too many auth/i.test(msg);
}

function isNonRetryableSmtpError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code) : '';
  if (isSmtpAuthCommandRateLimitError(err)) return false;
  if (code === 'EAUTH') return true;
  if (/535\b/.test(msg)) return true;
  if (/5\.7\.\d+/.test(msg)) return true;
  if (/authentication failed|invalid login|not allowed to authenticate|badcredentials|username and password not accepted/i.test(msg)) {
    return true;
  }
  if (/too many.*login|login.*rate limit|authentication.*rate|try again later/i.test(msg)) return true;
  return false;
}

/** Try another SMTP host only for retryable transport failures. Recipient rejects follow the address, not the server. */
function shouldFailoverToAlternateSmtp(err: unknown): boolean {
  if (isNonRetryableSmtpError(err)) return false;
  if (isSmtpAuthCommandRateLimitError(err)) return false;
  const outcome = classifySmtpFailure(err);
  return outcome.kind === 'failure' && outcome.retry;
}

function pickFromPool(servers: SmtpConfig[], exclude: Set<string>, fromEmail: string): SmtpConfig | null {
  const want = fromEmail.toLowerCase();
  const open = servers.filter((server) => !exclude.has(server.id));
  const sameFrom = open.filter((server) => server.fromEmail.toLowerCase() === want);
  const candidates = sameFrom.length > 0 ? sameFrom : open;
  if (candidates.length === 0) return null;
  return smtpRotationService.selectSmtp(candidates);
}

async function pickNextSmtpForJob(data: EmailJobData, exclude: Set<string>): Promise<SmtpConfig | null> {
  const { userId, fromEmail, smtpServerId } = data;

  if (smtpServerId && !exclude.has(smtpServerId)) {
    const bound = await smtpRotationService.getSmtpById(userId, smtpServerId);
    if (bound) return bound;
  }

  const healthy = await smtpRotationService.getBulkRotationPool(userId);
  const fromHealthy = pickFromPool(healthy, exclude, fromEmail);
  if (fromHealthy) return fromHealthy;

  const active = await smtpRotationService.getActiveBulkServers(userId);
  return pickFromPool(active, exclude, fromEmail);
}

function limitDetailFor(smtp: SmtpConfig): string {
  return smtp.maxSendsPerCampaign > 0
    ? `${smtp.fromEmail} reached its limit of ${smtp.maxSendsPerCampaign} emails for this campaign`
    : `${smtp.fromEmail} has reached its sending limit`;
}

async function processEmailJob(job: Job<EmailJobData>) {
  const { campaignId, recipientId, email, subject, html, text, fromEmail, replyTo, userId, attachments } =
    job.data;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { status: true },
  });

  if (!campaign || campaign.status === 'PAUSED' || campaign.status === 'CANCELLED') {
    return { skipped: true };
  }

  const recipientRow = await prisma.campaignRecipient.findUnique({
    where: { id: recipientId },
    select: { status: true },
  });
  if (!recipientRow) {
    await maybeCompleteCampaign(campaignId);
    publishCampaignTouch(userId, campaignId);
    return { skipped: true };
  }
  if (recipientRow.status !== 'PENDING') {
    await maybeCompleteCampaign(campaignId);
    publishCampaignTouch(userId, campaignId);
    return { skipped: true };
  }

  const suppressed =
    (await prisma.suppressionList.findFirst({ where: { userId, email } })) ||
    (await prisma.globalUnsubscribe.findUnique({ where: { email } }));

  if (suppressed) {
    const reasonText = String(suppressed.reason || 'unsubscribe').toLowerCase();
    const skippedType = reasonText.includes('bounce')
      ? 'BOUNCED'
      : reasonText.includes('spam')
        ? 'SPAM'
        : 'UNSUBSCRIBED';

    await prisma.campaignRecipient.update({
      where: { id: recipientId },
      data: {
        status: 'SKIPPED',
        error: 'Suppressed (unsubscribe/bounce/spam)',
      },
    });

    await prisma.emailEvent.create({
      data: {
        campaignId,
        recipientId,
        email,
        domain: emailDomain(email),
        eventType: skippedType,
        metadata: { source: 'native', stage: 'suppression-list', action: 'skipped', reason: reasonText },
      },
    });

    await maybeCompleteCampaign(campaignId);
    publishCampaignTouch(userId, campaignId);
    return { skipped: true, reason: 'suppressed' };
  }

  const mailAttachments = attachments?.length
    ? attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content, 'base64'),
        contentType: a.contentType,
      }))
    : undefined;

  const plainSource = !text?.trim() && html.trim() && !looksLikeHtml(html) ? html : null;
  const htmlForSend = plainSource ? plainTextToEmailHtml(plainSource) : html;
  const textFallback = (text && text.trim()) || plainSource || htmlToPlainText(htmlForSend) || undefined;

  const tracked = applyNativeTracking(
    htmlForSend,
    textFallback,
    buildTrackingLinks({
      u: userId,
      c: campaignId,
      r: recipientId,
    })
  );

  const triedSmtpIds = new Set<string>();
  let smtpForFailure: SmtpConfig | null = null;
  let lastErr: unknown = new Error('No SMTP attempt made');
  const owner = await prisma.user.findUnique({
    where: { id: userId },
    select: { smtpLimitMode: true },
  });
  const rotateOnLimit = owner?.smtpLimitMode === 'rotate';
  let sendAttempts = 0;
  let blockedByLimit = false;
  let lastWasLimit = false;
  let limitSmtpId = '';
  let limitDetail = '';
  let attemptedMessageId: string | undefined;

  const pauseForLimit = async () => {
    await pauseCampaignForSendLimit(
      campaignId,
      rotateOnLimit
        ? 'Every SMTP server has reached its send limit for this campaign. Choose another server or abort.'
        : limitDetail,
      limitSmtpId
    );
  };

  while (sendAttempts < MAX_SMTP_FAILOVERS && triedSmtpIds.size < 30) {
    const smtp = await pickNextSmtpForJob(job.data, triedSmtpIds);
    if (!smtp) {
      if (!blockedByLimit) {
        lastErr = new Error('No healthy SMTP server available for this campaign identity');
      }
      break;
    }
    triedSmtpIds.add(smtp.id);
    smtpForFailure = smtp;

    try {
      const reserved = await claimCampaignSmtpSend(campaignId, smtp.id, smtp.maxSendsPerCampaign);
      if (!reserved) {
        blockedByLimit = true;
        lastWasLimit = true;
        limitSmtpId = smtp.id;
        limitDetail = limitDetailFor(smtp);
        if (!rotateOnLimit) {
          await pauseForLimit();
          return { skipped: true, paused: true };
        }
        continue;
      }
      lastWasLimit = false;

      const replyForServer =
        replyTo && replyTo.trim().toLowerCase() !== fromEmail.trim().toLowerCase() ? replyTo : smtp.fromEmail;
      const protective = buildProtectiveHeaders({
        userId,
        campaignId,
        recipientId,
        recipientEmail: email,
        fromEmail: smtp.fromEmail,
        fromName: smtp.fromName,
        replyTo: replyForServer,
      });
      attemptedMessageId = protective.messageId;

      sendAttempts += 1;
      await acquireSmtpMinuteSlot(smtp.id, smtp.maxSendsPerMinute);

      const transporter = acquirePooledSmtpTransport(smtp);

      const startTime = Date.now();
      let info: { messageId?: string; response?: string };
      try {
        info = await transporter.sendMail({
          from: protective.from,
          to: email,
          subject: sanitizeMailSubject(subject),
          html: tracked.html,
          text: tracked.text,
          replyTo: protective.replyTo,
          attachments: mailAttachments,
          messageId: protective.messageId,
          date: protective.date,
          headers: protective.headers,
        });
      } catch (sendErr) {
        if (!isSmtpAuthCommandRateLimitError(sendErr)) {
          invalidatePooledSmtpTransport(smtp.id);
        }
        throw sendErr;
      }

      await prisma.campaignRecipient.update({
        where: { id: recipientId },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          messageId: info.messageId,
        },
      });

      const acceptedMessageId = info.messageId ?? protective.messageId;
      const smtpResponse = 'response' in info && typeof info.response === 'string' ? info.response : undefined;
      await prisma.emailEvent.create({
        data: {
          campaignId,
          recipientId,
          email,
          domain: emailDomain(email),
          eventType: 'SENT',
          messageId: acceptedMessageId,
          metadata: {
            source: 'native',
            stage: 'smtp-accept',
            response: smtpResponse ?? null,
            description: 'Receiving server accepted the message during SMTP. This is not an open or inbox confirmation.',
          },
        },
      });

      await prisma.campaign.update({
        where: { id: campaignId },
        data: { sentCount: { increment: 1 } },
      });

      await maybeCompleteCampaign(campaignId);
      publishCampaignTouch(userId, campaignId);
      await recycleContact(userId, job.data.contactId).catch((err) => {
        console.warn('[Recycle] Could not move sent address', job.data.contactId, err);
      });

      await smtpRotationService.recordSuccess(smtp.id, Date.now() - startTime);
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user?.licenseId) {
        await licenseService.incrementEmailUsage(userId, user.licenseId, 1);
      }

      if (smtp.sendDelayMs > 0) {
        await new Promise((r) => setTimeout(r, smtp.sendDelayMs));
      }

      return { success: true, messageId: info.messageId };
    } catch (err) {
      await releaseCampaignSmtpSend(campaignId, smtp.id).catch((releaseErr) => {
        console.warn('[SMTP limit] Could not release a reserved send', releaseErr);
      });
      if (isSmtpAccountSendLimit(err)) {
        blockedByLimit = true;
        lastWasLimit = true;
        limitSmtpId = smtp.id;
        limitDetail = limitDetailFor(smtp);
        sendAttempts = Math.max(0, sendAttempts - 1);
        await exhaustCampaignSmtpSend(campaignId, smtp.id).catch((exhaustErr) => {
          console.warn('[SMTP limit] Could not mark server full for this campaign', exhaustErr);
        });
        if (!rotateOnLimit) {
          await pauseForLimit();
          return { skipped: true, paused: true };
        }
        continue;
      }
      lastErr = err;
      lastWasLimit = false;
      if (shouldFailoverToAlternateSmtp(err)) {
        continue;
      }
      break;
    }
  }

  if (lastWasLimit && blockedByLimit) {
    await pauseForLimit();
    return { skipped: true, paused: true };
  }

  const err = lastErr;
  const outcome = classifySmtpFailure(err);
  const maxAttempts = Math.max(1, Number(job.opts.attempts ?? 1));
  const bullAttempt = job.attemptsMade ?? 1;
  const giveUp = !outcome.retry || bullAttempt >= maxAttempts;

  if (giveUp && outcome.kind === 'failure') {
    const paused = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { status: true, metadata: true },
    });
    const pauseReason =
      paused?.metadata && typeof paused.metadata === 'object' && !Array.isArray(paused.metadata)
        ? (paused.metadata as { pauseReason?: string }).pauseReason
        : undefined;
    if (paused?.status === 'PAUSED' && pauseReason === 'smtp-limit') {
      return { skipped: true, paused: true };
    }
    const activeServers = await smtpRotationService.getActiveBulkServers(userId);
    const authenticationRejected = isSmtpAuthenticationFailure(err);
    if (activeServers.length === 0 || authenticationRejected) {
      if (smtpForFailure && authenticationRejected) await smtpRotationService.recordFailure(smtpForFailure.id);
      await pauseCampaignForSmtpOutage(
        campaignId,
        activeServers.length === 0
          ? 'No active SMTP server is available for this campaign.'
          : outcome.message
      );
      return { skipped: true, paused: true };
    }
  }

  if (giveUp) {
    const errMsg = outcome.message;
    const triedList = [...triedSmtpIds];
    const detailMsg =
      triedList.length > 1
        ? `${errMsg} (tried ${triedList.length} SMTP host(s); failover exhausted)`
        : errMsg;
    const hardBounce = outcome.kind === 'hard-bounce';

    const alreadyLimitPaused = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { status: true, metadata: true },
    });
    const alreadyLimitReason =
      alreadyLimitPaused?.metadata &&
      typeof alreadyLimitPaused.metadata === 'object' &&
      !Array.isArray(alreadyLimitPaused.metadata)
        ? (alreadyLimitPaused.metadata as { pauseReason?: string }).pauseReason
        : undefined;
    if (alreadyLimitPaused?.status === 'PAUSED' && alreadyLimitReason === 'smtp-limit') {
      return { skipped: true, paused: true };
    }

    if (smtpForFailure) {
      if (hardBounce) await smtpRotationService.recordBounce(smtpForFailure.id);
      else await smtpRotationService.recordFailure(smtpForFailure.id);
    }

    if (hardBounce) {
      const domain = emailDomain(email);
      await prisma.suppressionList.upsert({
        where: { userId_email: { userId, email } },
        create: { userId, email, reason: 'bounce', domain },
        update: { reason: 'bounce', domain },
      });
    }

    await prisma.campaignRecipient.update({
      where: { id: recipientId },
      data: {
        status: hardBounce ? 'BOUNCED' : 'FAILED',
        error: detailMsg,
        messageId: attemptedMessageId,
      },
    });
    await recycleContact(userId, job.data.contactId).catch((err) => {
      console.warn('[Recycle] Could not move failed address', job.data.contactId, err);
    });

    await maybeCompleteCampaign(campaignId);
    publishCampaignTouch(userId, campaignId);

    await prisma.emailEvent.create({
      data: {
        campaignId,
        recipientId,
        email,
        domain: emailDomain(email),
        eventType: hardBounce ? 'BOUNCED' : 'FAILED',
        messageId: attemptedMessageId,
        metadata: {
          source: 'native',
          stage: 'smtp-reject',
          error: errMsg,
          responseCode: outcome.responseCode,
          severity: outcome.kind === 'soft-bounce' ? 'temporary' : 'permanent',
          smtpFailoverHosts: triedList.length > 1 ? triedList : undefined,
        },
      },
    });

    if (!outcome.retry) {
      throw new UnrecoverableError(errMsg);
    }
  }

  throw err instanceof Error ? err : new Error(String(err));
}

const worker = new Worker<EmailJobData>(
  QUEUE_NAMES.EMAIL_SEND,
  async (job) => {
    await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
    return processEmailJob(job);
  },
  {
    connection,
    concurrency: Math.max(1, env.EMAIL_WORKER_CONCURRENCY),
  }
);

worker.on('completed', (job) => {
  console.log(`[Worker] Job ${job.id} completed`);
});

worker.on('failed', (job, err) => {
  console.error(`[Worker] Job ${job?.id} failed:`, err?.message);
});

worker.on('error', (err) => {
  console.error('[Worker] Error:', err);
});

startSmtpTransportIdleSweep();
void ensureSmtpSchema()
  .then(() => ensureListSchema())
  .then(() => recycleProcessedContacts())
  .catch((err) => {
    console.error('[schema] Startup schema check failed', err);
  });
const trackingBase = buildTrackingBaseUrl();
if (!/^https:\/\//i.test(trackingBase) || /localhost|127\.0\.0\.1/i.test(trackingBase)) {
  console.warn(
    `[Worker] Tracking links use ${trackingBase}. Set TRACKING_BASE_URL to the public API origin so opens and clicks are recorded.`
  );
}
console.log('[Worker] Email worker started');
const SCHEDULE_POLL_MS = 30_000;
async function runScheduleTick() {
  try {
    const started = await startDueCampaigns();
    if (started > 0) console.log(`[Worker] Started ${started} scheduled campaign(s)`);
  } catch (err) {
    console.error('[Worker] Scheduled campaign check failed', err);
  }
}
void runScheduleTick();
setInterval(() => void runScheduleTick(), SCHEDULE_POLL_MS);
