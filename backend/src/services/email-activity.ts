import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';

export type EventTotals = { total: number; unique: number };

type CountRow = { eventType: string; total: number; unique: number };

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Counts of real tracking rows. SMTP-accept rows stored as DELIVERED are excluded. */
export async function eventTotalsForUser(userId: string): Promise<Record<string, EventTotals>> {
  const rows = await prisma.$queryRaw<CountRow[]>`
    SELECT e."eventType"::text AS "eventType",
           COUNT(*)::int AS total,
           COUNT(DISTINCT e."recipientId")::int AS "unique"
    FROM "EmailEvent" e
    INNER JOIN "Campaign" c ON c.id = e."campaignId"
    WHERE c."userId" = ${userId}
      AND NOT (e."eventType"::text = 'DELIVERED' AND COALESCE(e.metadata->>'stage', '') = 'smtp-accept')
      AND COALESCE(e.metadata->>'action', '') <> 'skipped'
    GROUP BY e."eventType"
  `;
  const out: Record<string, EventTotals> = {};
  for (const row of rows) {
    out[row.eventType] = { total: asNumber(row.total), unique: asNumber(row.unique) };
  }
  return out;
}

export type CampaignEngagement = {
  openedCount: number;
  clickedCount: number;
  unsubscribeCount: number;
  spamCount: number;
};

const EMPTY_ENGAGEMENT: CampaignEngagement = {
  openedCount: 0,
  clickedCount: 0,
  unsubscribeCount: 0,
  spamCount: 0,
};

/** Unique recipients per campaign for actions a person actually took. */
export async function engagementForCampaigns(campaignIds: string[]): Promise<Map<string, CampaignEngagement>> {
  const map = new Map<string, CampaignEngagement>();
  if (campaignIds.length === 0) return map;

  const rows = await prisma.$queryRaw<Array<{ campaignId: string; eventType: string; unique: number }>>`
    SELECT e."campaignId" AS "campaignId",
           e."eventType"::text AS "eventType",
           COUNT(DISTINCT e."recipientId")::int AS "unique"
    FROM "EmailEvent" e
    WHERE e."campaignId" IN (${Prisma.join(campaignIds)})
      AND e."eventType"::text IN ('OPENED', 'CLICKED', 'UNSUBSCRIBED', 'SPAM')
    GROUP BY e."campaignId", e."eventType"
  `;

  for (const row of rows) {
    const current = map.get(row.campaignId) ?? { ...EMPTY_ENGAGEMENT };
    const unique = asNumber(row.unique);
    if (row.eventType === 'OPENED') current.openedCount = unique;
    else if (row.eventType === 'CLICKED') current.clickedCount = unique;
    else if (row.eventType === 'UNSUBSCRIBED') current.unsubscribeCount = unique;
    else if (row.eventType === 'SPAM') current.spamCount = unique;
    map.set(row.campaignId, current);
  }
  return map;
}

export function emptyEngagement(): CampaignEngagement {
  return { ...EMPTY_ENGAGEMENT };
}
