import { prisma } from '../utils/prisma';

/** Reserve one accepted send. A limit of 0 still records the send and always allows it. */
export async function claimCampaignSmtpSend(campaignId: string, smtpServerId: string, limit: number): Promise<boolean> {
  if (limit <= 0) {
    await prisma.$executeRaw`
      INSERT INTO "CampaignSmtpSend" ("campaignId", "smtpServerId", "sentCount")
      VALUES (${campaignId}, ${smtpServerId}, 1)
      ON CONFLICT ("campaignId", "smtpServerId")
      DO UPDATE SET "sentCount" = "CampaignSmtpSend"."sentCount" + 1
    `;
    return true;
  }
  const rows = await prisma.$queryRaw<{ sentCount: number }[]>`
    INSERT INTO "CampaignSmtpSend" ("campaignId", "smtpServerId", "sentCount")
    VALUES (${campaignId}, ${smtpServerId}, 1)
    ON CONFLICT ("campaignId", "smtpServerId")
    DO UPDATE SET "sentCount" = "CampaignSmtpSend"."sentCount" + 1
    WHERE "CampaignSmtpSend"."sentCount" < ${limit}
    RETURNING "sentCount"
  `;
  return rows.length > 0;
}

/** Give back a reserved send when the message was not accepted. */
export async function releaseCampaignSmtpSend(campaignId: string, smtpServerId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "CampaignSmtpSend"
    SET "sentCount" = GREATEST("sentCount" - 1, 0)
    WHERE "campaignId" = ${campaignId} AND "smtpServerId" = ${smtpServerId}
  `;
}
