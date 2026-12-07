import { prisma } from '../utils/prisma';

/** Provider refused more mail from this account. Above any configured cap so a later release cannot reopen it. */
export const PROVIDER_EXHAUSTED_COUNT = 2_000_000_000;

/** Reserve one accepted send. A limit of 0 still records the send until the provider itself refuses. */
export async function claimCampaignSmtpSend(campaignId: string, smtpServerId: string, limit: number): Promise<boolean> {
  const ceiling = limit <= 0 ? PROVIDER_EXHAUSTED_COUNT : limit;
  const rows = await prisma.$queryRaw<{ sentCount: number }[]>`
    INSERT INTO "CampaignSmtpSend" ("campaignId", "smtpServerId", "sentCount")
    VALUES (${campaignId}, ${smtpServerId}, 1)
    ON CONFLICT ("campaignId", "smtpServerId")
    DO UPDATE SET "sentCount" = "CampaignSmtpSend"."sentCount" + 1
    WHERE "CampaignSmtpSend"."sentCount" < ${ceiling}
    RETURNING "sentCount"
  `;
  return rows.length > 0;
}

/** Give back a reserved send when the message was not accepted. */
export async function releaseCampaignSmtpSend(campaignId: string, smtpServerId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "CampaignSmtpSend"
    SET "sentCount" = CASE
      WHEN "sentCount" >= ${PROVIDER_EXHAUSTED_COUNT} THEN "sentCount"
      ELSE GREATEST("sentCount" - 1, 0)
    END
    WHERE "campaignId" = ${campaignId} AND "smtpServerId" = ${smtpServerId}
  `;
}

export type CampaignSmtpUsageRow = {
  id: string;
  name: string;
  fromEmail: string;
  isActive: boolean;
  healthScore: number;
  bulkSendEnabled: boolean;
  maxSendsPerCampaign: number;
  /** Accepted messages reserved for this campaign. A provider stop does not invent a count. */
  sentCount: number;
  providerStopped: boolean;
  atCap: boolean;
  eligible: boolean;
};

/** Per-server accepted sends for one campaign, including servers that have not sent yet. */
export async function campaignSmtpUsage(userId: string, campaignId: string): Promise<CampaignSmtpUsageRow[] | null> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    select: { id: true },
  });
  if (!campaign) return null;

  const servers = await prisma.smtpServer.findMany({
    where: { userId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      fromEmail: true,
      isActive: true,
      healthScore: true,
      bulkSendEnabled: true,
      maxSendsPerCampaign: true,
    },
  });
  const usage = await prisma.$queryRaw<{ smtpServerId: string; sentCount: number }[]>`
    SELECT "smtpServerId", "sentCount"
    FROM "CampaignSmtpSend"
    WHERE "campaignId" = ${campaignId}
  `;
  const sentByServer = new Map(usage.map((row) => [row.smtpServerId, Number(row.sentCount) || 0]));

  return servers
    .map((server) => {
      const raw = sentByServer.get(server.id) ?? 0;
      const providerStopped = raw >= PROVIDER_EXHAUSTED_COUNT;
      const sentCount = providerStopped ? 0 : raw;
      const atCap = server.maxSendsPerCampaign > 0 && raw >= server.maxSendsPerCampaign;
      const eligible =
        server.isActive &&
        server.bulkSendEnabled &&
        server.healthScore >= 30 &&
        !atCap &&
        !providerStopped;
      return {
        id: server.id,
        name: server.name,
        fromEmail: server.fromEmail,
        isActive: server.isActive,
        healthScore: server.healthScore,
        bulkSendEnabled: server.bulkSendEnabled,
        maxSendsPerCampaign: server.maxSendsPerCampaign,
        sentCount,
        providerStopped,
        atCap,
        eligible,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.sentCount - b.sentCount);
}

/** Accepted campaign messages per SMTP, ignoring a provider-stop marker. */
export async function campaignEmailsSentByServer(userId: string): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ smtpServerId: string; sent: number }[]>`
    SELECT s."smtpServerId" AS "smtpServerId", COALESCE(SUM(s."sentCount"), 0)::int AS "sent"
    FROM "CampaignSmtpSend" s
    INNER JOIN "Campaign" c ON c.id = s."campaignId"
    WHERE c."userId" = ${userId} AND s."sentCount" < ${PROVIDER_EXHAUSTED_COUNT}
    GROUP BY s."smtpServerId"
  `;
  return new Map(rows.map((row) => [row.smtpServerId, Number(row.sent) || 0]));
}

/** Drop a provider-refusal marker so resume can send on an active server again. Configured caps stay. */
export async function clearProviderExhaustedSends(campaignId: string): Promise<void> {
  await prisma.$executeRaw`
    DELETE FROM "CampaignSmtpSend"
    WHERE "campaignId" = ${campaignId} AND "sentCount" >= ${PROVIDER_EXHAUSTED_COUNT}
  `;
}

/** The provider rejected further mail from this account. Later messages skip it without marking it unhealthy. */
export async function exhaustCampaignSmtpSend(campaignId: string, smtpServerId: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "CampaignSmtpSend" ("campaignId", "smtpServerId", "sentCount")
    VALUES (${campaignId}, ${smtpServerId}, ${PROVIDER_EXHAUSTED_COUNT})
    ON CONFLICT ("campaignId", "smtpServerId")
    DO UPDATE SET "sentCount" = GREATEST("CampaignSmtpSend"."sentCount", ${PROVIDER_EXHAUSTED_COUNT})
  `;
}
