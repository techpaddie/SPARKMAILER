import { Response } from 'express';
import { prisma } from '../../utils/prisma';
import { env } from '../../config';
import { emailQueue } from '../../queue/email.queue';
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
      select: { status: true },
    }),
    emailQueue.getJobCounts().catch(() => ({ waiting: 0, active: 0, completed: 0, failed: 0 })),
    prisma.emailEvent.groupBy({
      by: ['eventType'],
      where: {
        campaign: { userId },
        NOT: { metadata: { path: ['action'], equals: 'skipped' } },
      },
      _count: true,
    }),
  ]);

  const totalConfigured = smtpServers.length;
  const activeSmtp = smtpServers.filter((s) => s.isActive).length;
  const healthySmtp = smtpServers.filter((s) => s.isActive && s.healthScore >= 30).length;
  const ratePerSecond = env.SEND_RATE_PER_SECOND ?? 10;
  const sendingCapacityPerHour = healthySmtp > 0 ? ratePerSecond * 3600 : 0;
  const pending = (jobCounts.waiting ?? 0) + (jobCounts.active ?? 0);

  const delivered = emailEvents.find((e) => e.eventType === 'DELIVERED')?._count ?? 0;
  const bounced = emailEvents.find((e) => e.eventType === 'BOUNCED')?._count ?? 0;
  const failed = emailEvents.find((e) => e.eventType === 'FAILED')?._count ?? 0;
  const attempted = delivered + bounced + failed;
  const deliveryRate = attempted > 0 ? Math.round((delivered / attempted) * 100) : null;

  const statusCounts = { ACTIVE: 0, SCHEDULED: 0, COMPLETED: 0, DRAFT: 0, PAUSED: 0, QUEUED: 0, SENDING: 0, FAILED: 0, CANCELLED: 0 };
  campaigns.forEach((c) => {
    statusCounts[c.status as keyof typeof statusCounts] = (statusCounts[c.status as keyof typeof statusCounts] ?? 0) + 1;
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
};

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
    reason: metadata?.reason ?? metadata?.error ?? metadata?.response ?? null,
    description: metadata?.description ?? (metadata?.url ? metadata.url : null),
    severity: metadata?.severity ?? null,
    responseCode: metadata?.responseCode ?? null,
  };
}

export async function getTracking(req: AuthenticatedRequest, res: Response) {
  const userId = req.user!.id;

  const [eventCounts, recentEvents, recentSuppressions, suppressedTotal] = await Promise.all([
    prisma.emailEvent.groupBy({
      by: ['eventType'],
      where: {
        campaign: { userId },
        NOT: { metadata: { path: ['action'], equals: 'skipped' } },
      },
      _count: true,
    }),
    prisma.emailEvent.findMany({
      where: { campaign: { userId } },
      include: { campaign: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.suppressionList.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.suppressionList.count({ where: { userId } }),
  ]);

  const countOf = (type: string) => eventCounts.find((item) => item.eventType === type)?._count ?? 0;

  const summary = {
    sent: countOf('SENT'),
    delivered: countOf('DELIVERED'),
    opened: countOf('OPENED'),
    clicked: countOf('CLICKED'),
    unsubscribes: countOf('UNSUBSCRIBED'),
    bounces: countOf('BOUNCED'),
    failures: countOf('FAILED'),
    spamReports: countOf('SPAM'),
    suppressed: suppressedTotal,
  };

  const deliveryContext = {
    labels: {
      bouncesShort: 'Permanent recipient rejects recorded from the SMTP response',
      bouncesDetail:
        'Accepted means the receiving server took the message during SMTP. A bounce is a permanent recipient reject (and that address is suppressed). A failure is an auth, network, or policy error and does not suppress the recipient. Unsubscribes and spam reports are recorded when the recipient uses the links in the message. Opens and clicks are recorded by this server.',
    },
  };

  const mapped = recentEvents.map(mapTrackingEvent);

  res.json({
    summary,
    deliveryContext,
    recentEvents: mapped,
    recentUnsubscribes: mapped.filter((event) => event.eventType === 'UNSUBSCRIBED' && event.action !== 'skipped'),
    recentBounces: mapped.filter((event) => event.eventType === 'BOUNCED' && event.action !== 'skipped'),
    recentFailures: mapped.filter((event) => event.eventType === 'FAILED'),
    recentSpam: mapped.filter((event) => event.eventType === 'SPAM' && event.action !== 'skipped'),
    recentDeliveries: mapped.filter((event) => event.eventType === 'DELIVERED' || event.eventType === 'SENT'),
    recentSuppressions: recentSuppressions.map((item) => ({
      id: item.id,
      email: item.email,
      reason: item.reason,
      domain: item.domain,
      createdAt: item.createdAt,
    })),
  });
}
