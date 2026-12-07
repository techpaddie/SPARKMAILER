import { Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../utils/prisma';
import { publishCampaignTouch } from '../../realtime/publisher';
import { emptyCampaignProgress, progressFromStatusRows } from '../../services/campaign-progress';
import { emptyEngagement, engagementForCampaigns } from '../../services/email-activity';
import type { AuthenticatedRequest } from '../../middleware/types';
import { zodErrorMessage } from '../../utils/zod-error';
import { type BodyFormat } from '../../services/email-body';
import { findProcessedEmails } from '../../services/campaign-recipients';
import { CampaignSendError, dispatchCampaignSend } from '../../services/campaign-send';
import { campaignSmtpUsage } from '../../services/smtp-send-limit';

const attachmentSchema = z.object({
  filename: z.string().min(1),
  contentType: z.string().min(1),
  content: z.string().min(1),
});

const createSchema = z.object({
  name: z.string().min(1),
  subject: z.string().min(1),
  listId: z.string().uuid(),
  templateId: z.string().uuid().optional(),
  customHtml: z.string().optional(),
  bodyFormat: z.enum(['text', 'html']).optional(),
  replyTo: z.string().email().optional().or(z.literal('')),
  scheduledAt: z.string().datetime().optional(),
  attachments: z.array(attachmentSchema).max(10).optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  subject: z.string().min(1).optional(),
  customHtml: z.string().optional(),
  bodyFormat: z.enum(['text', 'html']).optional(),
  replyTo: z.string().email().optional().or(z.literal('')),
});

export async function create(req: AuthenticatedRequest, res: Response) {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }

  const { name, subject, listId, templateId, customHtml, bodyFormat, replyTo, scheduledAt, attachments } = parsed.data;
  const userId = req.user!.id;

  const list = await prisma.list.findFirst({ where: { id: listId, userId } });
  if (!list) {
    res.status(404).json({ error: 'List not found' });
    return;
  }
  if (list.isRecycle) {
    res.status(400).json({
      error: 'The Recycle List keeps addresses that were already sent or permanently failed. Choose an active mailing list.',
    });
    return;
  }

  const contacts = await prisma.contact.findMany({
    where: { listId },
  });
  const processedEmails = await findProcessedEmails(
    userId,
    contacts.map((contact) => contact.email)
  );
  const eligible = contacts.filter((contact) => !processedEmails.has(contact.email.trim().toLowerCase()));
  if (contacts.length > 0 && eligible.length === 0) {
    res.status(400).json({
      error: 'Every address on this list was already sent or failed, so there is nobody left to mail.',
    });
    return;
  }

  if (scheduledAt) {
    const when = new Date(scheduledAt);
    if (when.getTime() <= Date.now()) {
      res.status(400).json({ error: 'Choose a future date and time for the schedule.' });
      return;
    }
  }

  const typedBody = customHtml?.trim() ?? '';
  let htmlContent = '';
  let storedFormat: BodyFormat | undefined;
  if (typedBody) {
    htmlContent = typedBody;
    storedFormat = bodyFormat === 'html' ? 'html' : 'text';
  } else if (templateId) {
    const template = await prisma.template.findFirst({
      where: { id: templateId, userId },
    });
    if (template) {
      htmlContent = template.htmlContent;
      storedFormat = 'html';
    }
  }

  const metadata: {
    htmlContent?: string;
    bodyFormat?: BodyFormat;
    replyTo?: string;
    attachments?: { filename: string; contentType: string; content: string }[];
  } = {};
  if (htmlContent) {
    metadata.htmlContent = htmlContent;
    if (storedFormat) metadata.bodyFormat = storedFormat;
  }
  if (replyTo?.trim()) metadata.replyTo = replyTo.trim();
  if (attachments?.length) metadata.attachments = attachments;

  const campaign = await prisma.campaign.create({
    data: {
      userId,
      name,
      subject,
      listId,
      templateId,
      status: 'DRAFT',
      scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
      totalRecipients: eligible.length,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    },
  });

  if (eligible.length > 0) {
    await prisma.campaignRecipient.createMany({
      data: eligible.map((c) => ({
        campaignId: campaign.id,
        contactId: c.id,
      })),
    });
  }

  res.status(201).json({ ...campaign, excludedCount: contacts.length - eligible.length });
}

export async function list(req: AuthenticatedRequest, res: Response) {
  const campaigns = await prisma.campaign.findMany({
    where: { userId: req.user!.id },
    include: { list: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
  });
  const campaignIds = campaigns.map((c) => c.id);
  const recipientCounts = campaignIds.length
    ? await prisma.campaignRecipient.groupBy({
        by: ['campaignId', 'status'],
        where: { campaignId: { in: campaignIds } },
        _count: true,
      })
    : [];
  const grouped = new Map<string, { status: string; _count: number }[]>();
  recipientCounts.forEach((row) => {
    const list = grouped.get(row.campaignId) ?? [];
    list.push({ status: row.status, _count: row._count });
    grouped.set(row.campaignId, list);
  });
  const engagement = await engagementForCampaigns(campaignIds);
  const withCounts = campaigns.map((c) => {
    const progress = grouped.has(c.id) ? progressFromStatusRows(grouped.get(c.id)!) : emptyCampaignProgress();
    return {
      ...c,
      sentCount: progress.acceptedCount,
      ...progress,
      ...(engagement.get(c.id) ?? emptyEngagement()),
    };
  });
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json(withCounts);
}

export async function getOne(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
    include: {
      list: { select: { id: true, name: true, contactCount: true } },
      template: { select: { id: true, name: true, htmlContent: true } },
      _count: { select: { recipients: true } },
    },
  });
  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }
  const recipientCounts = await prisma.campaignRecipient.groupBy({
    by: ['status'],
    where: { campaignId: id },
    _count: true,
  });
  const progress = progressFromStatusRows(
    recipientCounts.map((row) => ({ status: row.status, _count: row._count }))
  );
  const engagement = await engagementForCampaigns([id]);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({
    ...campaign,
    sentCount: progress.acceptedCount,
    ...progress,
    ...(engagement.get(id) ?? emptyEngagement()),
  });
}

export async function smtpUsage(req: AuthenticatedRequest, res: Response) {
  const usage = await campaignSmtpUsage(req.user!.id, req.params.id);
  if (!usage) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json(usage);
}

export async function startCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const existing = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
    select: { status: true },
  });
  if (!existing) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }
  if (existing.status !== 'DRAFT' && existing.status !== 'QUEUED') {
    res.status(400).json({ error: 'Campaign cannot be started' });
    return;
  }

  try {
    const result = await dispatchCampaignSend({
      campaignId: id,
      userId: req.user!.id,
      allowedStatuses: ['DRAFT', 'QUEUED'],
      countUsage: existing.status === 'DRAFT',
    });
    res.json({ success: true, queued: result.queued, skipped: result.skipped });
  } catch (err) {
    if (err instanceof CampaignSendError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
}

export async function pauseCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
  });

  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }

  if (campaign.status !== 'SENDING' && campaign.status !== 'QUEUED') {
    res.status(400).json({ error: 'Only running campaigns can be paused' });
    return;
  }

  const metadata = (campaign.metadata && typeof campaign.metadata === 'object' && !Array.isArray(campaign.metadata)
    ? { ...(campaign.metadata as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  metadata.pauseReason = 'manual';
  delete metadata.pauseDetail;
  await prisma.campaign.update({
    where: { id },
    data: {
      status: 'PAUSED',
      metadata: metadata as object,
    },
  });

  publishCampaignTouch(req.user!.id, id);
  res.json({ success: true });
}

export async function resumeCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const existing = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
    select: { metadata: true },
  });
  const pauseReason = (existing?.metadata as { pauseReason?: string } | null)?.pauseReason;
  if (pauseReason === 'smtp-limit') {
    res.status(400).json({ error: 'This campaign is paused at an SMTP send limit. Choose another server or abort.' });
    return;
  }
  try {
    const result = await dispatchCampaignSend({
      campaignId: id,
      userId: req.user!.id,
      allowedStatuses: ['PAUSED'],
      countUsage: false,
    });
    res.json({ success: true, queued: result.queued, skipped: result.skipped });
  } catch (err) {
    if (err instanceof CampaignSendError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
}

const continueSchema = z.object({
  smtpServerId: z.string().uuid(),
});

export async function continueWithSmtp(req: AuthenticatedRequest, res: Response) {
  const parsed = continueSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose an SMTP server to continue.' });
    return;
  }
  const { id } = req.params;
  const existing = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
    select: { status: true, metadata: true },
  });
  if (!existing) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }
  const pauseReason = (existing.metadata as { pauseReason?: string } | null)?.pauseReason;
  if (existing.status !== 'PAUSED' || pauseReason !== 'smtp-limit') {
    res.status(400).json({ error: 'This campaign is not waiting on an SMTP send limit.' });
    return;
  }
  try {
    const result = await dispatchCampaignSend({
      campaignId: id,
      userId: req.user!.id,
      allowedStatuses: ['PAUSED'],
      countUsage: false,
      smtpServerId: parsed.data.smtpServerId,
    });
    res.json({ success: true, queued: result.queued, skipped: result.skipped });
  } catch (err) {
    if (err instanceof CampaignSendError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
}

export async function abortCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }
  const pauseReason = (campaign.metadata as { pauseReason?: string } | null)?.pauseReason;
  if (campaign.status !== 'PAUSED' || pauseReason !== 'smtp-limit') {
    res.status(400).json({ error: 'Only a campaign paused at an SMTP send limit can be aborted here.' });
    return;
  }
  await prisma.campaign.update({
    where: { id },
    data: { status: 'CANCELLED', completedAt: new Date() },
  });
  publishCampaignTouch(req.user!.id, id);
  res.json({ success: true });
}

export async function updateCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
  });

  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }

  if (campaign.status !== 'DRAFT' && campaign.status !== 'PAUSED') {
    res.status(400).json({ error: 'Only draft or paused campaigns can be edited' });
    return;
  }

  const data: { name?: string; subject?: string; metadata?: Record<string, unknown> } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.subject !== undefined) data.subject = parsed.data.subject;

  if (parsed.data.customHtml !== undefined || parsed.data.bodyFormat !== undefined || parsed.data.replyTo !== undefined) {
    const prevMeta = (campaign.metadata as { htmlContent?: string; bodyFormat?: BodyFormat; replyTo?: string } | null) || {};
    data.metadata = {
      ...prevMeta,
      ...(parsed.data.customHtml !== undefined ? { htmlContent: parsed.data.customHtml } : {}),
      ...(parsed.data.bodyFormat !== undefined ? { bodyFormat: parsed.data.bodyFormat } : {}),
      ...(parsed.data.replyTo !== undefined ? { replyTo: parsed.data.replyTo || undefined } : {}),
    };
  }

  const updated = await prisma.campaign.update({
    where: { id },
    data: data as { name?: string; subject?: string; metadata?: object },
  });

  res.json(updated);
}

export async function deleteCampaign(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: req.user!.id },
  });

  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found' });
    return;
  }

  if (campaign.status === 'QUEUED' || campaign.status === 'SENDING') {
    res.status(400).json({ error: 'Running campaigns cannot be deleted. Pause or wait until completed.' });
    return;
  }

  await prisma.emailEvent.deleteMany({ where: { campaignId: id } });
  await prisma.campaignRecipient.deleteMany({ where: { campaignId: id } });
  await prisma.campaign.delete({ where: { id } });

  res.json({ success: true });
}
