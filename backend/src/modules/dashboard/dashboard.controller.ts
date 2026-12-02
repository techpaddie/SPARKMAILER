import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { env } from '../../config';
import { emailQueue } from '../../queue/email.queue';
import { eventTotalsForUser } from '../../services/email-activity';
import type { AuthenticatedRequest } from '../../middleware/types';

export async function getStats(req: AuthenticatedRequest, res: Response) {
  const userId = req.user!.id;

  const [smtpServers, campaigns, jobCounts, emailEvents] = await Promise.all([
    prisma.smtpServer.findMany({
      where: { userId },
      select: { id: true, name: true, host: true, port: true, fromEmail: true, isActive: true, healthScore: true },
    }),
    prisma.campaign.findMany({
      where: { userId },
      select: { status: true, scheduledAt: true },
    }),
    emailQueue.getJobCounts().catch(() => ({ waiting: 0, active: 0, completed: 0, failed: 0 })),
    eventTotalsForUser(userId),
  ]);

  const totalConfigured = smtpServers.length;
  const activeSmtp = smtpServers.filter((s) => s.isActive).length;
  const healthySmtp = smtpServers.filter((s) => s.isActive && s.healthScore >= 30).length;
  const ratePerSecond = env.SEND_RATE_PER_SECOND ?? 10;
  const sendingCapacityPerHour = healthySmtp > 0 ? ratePerSecond * 3600 : 0;
  const pending = (jobCounts.waiting ?? 0) + (jobCounts.active ?? 0);

  const sent = emailEvents.SENT?.total ?? 0;
  const bounced = emailEvents.BOUNCED?.total ?? 0;
  const failed = emailEvents.FAILED?.total ?? 0;
  const attempted = sent + bounced + failed;
  const deliveryRate = attempted > 0 ? Math.round((sent / attempted) * 100) : null;

  const statusCounts = { ACTIVE: 0, SCHEDULED: 0, COMPLETED: 0, DRAFT: 0, PAUSED: 0, QUEUED: 0, SENDING: 0, FAILED: 0, CANCELLED: 0 };
  const now = Date.now();
  campaigns.forEach((c) => {
    const scheduled =
      c.status === 'DRAFT' && c.scheduledAt != null && new Date(c.scheduledAt).getTime() > now;
    const key = scheduled ? 'SCHEDULED' : c.status;
    statusCounts[key as keyof typeof statusCounts] = (statusCounts[key as keyof typeof statusCounts] ?? 0) + 1;
  });
  const active = (statusCounts.QUEUED ?? 0) + (statusCounts.SENDING ?? 0);

  res.json({
    smtpServers: { total: totalConfigured, active: activeSmtp, healthy: healthySmtp, servers: smtpServers },
    sendingCapacityPerHour,
    queuePending: pending,
    deliveryRate,
    campaigns: {
      total: campaigns.length,
      active,
      scheduled: statusCounts.SCHEDULED ?? 0,
      completed: statusCounts.COMPLETED ?? 0,
      draft: statusCounts.DRAFT ?? 0,
      paused: statusCounts.PAUSED ?? 0,
    },
  });
}

type EventMetadata = {
  source?: string;
  stage?: string;
  reason?: string;
  error?: string;
  response?: string;
  responseCode?: number | null;
  severity?: string;
  url?: string;
  action?: string;
  providerEvent?: string;
  description?: string;
  ip?: string | null;
  userAgent?: string | null;
};

function humanDetail(eventType: string, metadata: EventMetadata | null): string | null {
  if (eventType === 'SENT') {
    return metadata?.response
      ? `Receiving server accepted the message: ${metadata.response}`
      : 'Receiving server accepted the message during SMTP. This is not an open or inbox confirmation.';
  }
  if (eventType === 'OPENED') return 'Recipient loaded the tracking image.';
  if (eventType === 'CLICKED') return metadata?.url ? `Clicked ${metadata.url}` : 'Recipient clicked a tracked link.';
  if (eventType === 'BOUNCED') return metadata?.error ?? metadata?.response ?? 'Permanent recipient reject.';
  if (eventType === 'FAILED') return metadata?.error ?? metadata?.response ?? 'The message was not accepted.';
  if (eventType === 'UNSUBSCRIBED') return 'Recipient used the unsubscribe link.';
  if (eventType === 'SPAM') return 'Recipient used the report-spam link.';
  return metadata?.description ?? metadata?.reason ?? metadata?.error ?? metadata?.response ?? null;
}

function mapTrackingEvent(event: {
  id: string;
  email: string;
  domain: string | null;
  createdAt: Date;
  messageId: string | null;
  eventType: string;
  campaignId: string;
  metadata: unknown;
  campaign: { name: string } | null;
}) {
  const metadata = (event.metadata as EventMetadata | null) ?? null;
  return {
    id: event.id,
    email: event.email,
    domain: event.domain,
    createdAt: event.createdAt,
    messageId: event.messageId,
    eventType: event.eventType,
    campaignId: event.campaignId,
    campaignName: event.campaign?.name ?? null,
    source: metadata?.source ?? 'native',
    stage: metadata?.stage ?? null,
    action: metadata?.action ?? null,
    providerEvent: metadata?.providerEvent ?? null,
    reason: humanDetail(event.eventType, metadata),
    description: metadata?.url ?? metadata?.description ?? null,
    severity: metadata?.severity ?? null,
    responseCode: metadata?.responseCode ?? null,
    ip: metadata?.ip ?? null,
    userAgent: metadata?.userAgent ?? null,
  };
}

const realActivityWhere = {
  NOT: [
    {
      eventType: 'DELIVERED' as const,
      metadata: { path: ['stage'], equals: 'smtp-accept' },
    },
    { metadata: { path: ['action'], equals: 'skipped' } },
  ],
};

function recentOf(userId: string, eventType?: Prisma.EmailEventWhereInput['eventType']) {
  return prisma.emailEvent.findMany({
    where: {
      campaign: { userId },
      ...realActivityWhere,
      ...(eventType ? { eventType } : {}),
    },
    include: { campaign: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: eventType ? 100 : 150,
  });
}

export async function getTracking(req: AuthenticatedRequest, res: Response) {
  const userId = req.user!.id;

  const [totals, recentEvents, recentSent, recentOpens, recentClicks, recentBounces, recentFailures, recentUnsubscribes, recentSpam, recentSuppressions, suppressedTotal] =
    await Promise.all([
      eventTotalsForUser(userId),
      recentOf(userId),
      recentOf(userId, 'SENT'),
      recentOf(userId, 'OPENED'),
      recentOf(userId, 'CLICKED'),
      recentOf(userId, 'BOUNCED'),
      recentOf(userId, 'FAILED'),
      recentOf(userId, 'UNSUBSCRIBED'),
      recentOf(userId, 'SPAM'),
      prisma.suppressionList.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.suppressionList.count({ where: { userId } }),
    ]);

  const totalOf = (type: string) => totals[type]?.total ?? 0;
  const uniqueOf = (type: string) => totals[type]?.unique ?? 0;

  const summary = {
    sent: totalOf('SENT'),
    delivered: totalOf('DELIVERED'),
    opened: uniqueOf('OPENED'),
    openedTotal: totalOf('OPENED'),
    clicked: uniqueOf('CLICKED'),
    clickedTotal: totalOf('CLICKED'),
    unsubscribes: uniqueOf('UNSUBSCRIBED') || totalOf('UNSUBSCRIBED'),
    bounces: totalOf('BOUNCED'),
    failures: totalOf('FAILED'),
    spamReports: uniqueOf('SPAM') || totalOf('SPAM'),
    suppressed: suppressedTotal,
  };

  const deliveryContext = {
    labels: {
      bouncesShort: 'Permanent recipient rejects recorded from the SMTP response',
      bouncesDetail:
        'Sent means the receiving server accepted the message during SMTP. Opens and clicks are recorded only when a recipient loads the tracking image or follows a tracked link. A bounce is a permanent recipient reject. A failure is an auth, network, or policy error. Unsubscribes and spam reports come from the links in the message.',
    },
  };

  res.json({
    summary,
    deliveryContext,
    recentEvents: recentEvents.map(mapTrackingEvent),
    recentSent: recentSent.map(mapTrackingEvent),
    recentOpens: recentOpens.map(mapTrackingEvent),
    recentClicks: recentClicks.map(mapTrackingEvent),
    recentUnsubscribes: recentUnsubscribes.map(mapTrackingEvent),
    recentBounces: recentBounces.map(mapTrackingEvent),
    recentFailures: recentFailures.map(mapTrackingEvent),
    recentSpam: recentSpam.map(mapTrackingEvent),
    recentDeliveries: recentSent.map(mapTrackingEvent),
    recentSuppressions: recentSuppressions.map((item) => ({
      id: item.id,
      email: item.email,
      reason: item.reason,
      domain: item.domain,
      createdAt: item.createdAt,
    })),
  });
}
