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
