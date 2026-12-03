import { prisma } from './prisma';

/**
 * SmtpServer was introduced with prisma db push, and `weight` never had a migration.
 * A database that can list nothing and still reject inserts is missing one of those
 * columns, or the table itself. Repair it on boot so saving a server does not depend
 * on the Prisma CLI, which is not installed in the production image.
 */
const REPAIR_SQL = `
DO $$
BEGIN
  IF to_regclass('"SmtpServer"') IS NULL THEN
    CREATE TABLE "SmtpServer" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "host" TEXT NOT NULL,
      "port" INTEGER NOT NULL DEFAULT 587,
      "secure" BOOLEAN NOT NULL DEFAULT false,
      "username" TEXT NOT NULL,
      "passwordEnc" TEXT NOT NULL,
      "fromEmail" TEXT NOT NULL,
      "fromName" TEXT,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "bulkSendEnabled" BOOLEAN NOT NULL DEFAULT true,
      "healthScore" DOUBLE PRECISION NOT NULL DEFAULT 100,
      "successCount" INTEGER NOT NULL DEFAULT 0,
      "failureCount" INTEGER NOT NULL DEFAULT 0,
      "bounceCount" INTEGER NOT NULL DEFAULT 0,
      "avgResponseMs" INTEGER NOT NULL DEFAULT 0,
      "lastUsedAt" TIMESTAMP(3),
      "lastHealthAt" TIMESTAMP(3),
      "weight" INTEGER NOT NULL DEFAULT 10,
      "sendDelayMs" INTEGER NOT NULL DEFAULT 0,
      "maxSendsPerMinute" INTEGER NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "SmtpServer_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "SmtpServer_userId_idx" ON "SmtpServer"("userId");
    CREATE INDEX "SmtpServer_isActive_idx" ON "SmtpServer"("isActive");
    CREATE INDEX "SmtpServer_healthScore_idx" ON "SmtpServer"("healthScore");
    ALTER TABLE "SmtpServer"
      ADD CONSTRAINT "SmtpServer_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  ELSE
    ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "weight" INTEGER NOT NULL DEFAULT 10;
    ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "sendDelayMs" INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "maxSendsPerMinute" INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "bulkSendEnabled" BOOLEAN NOT NULL DEFAULT true;
  END IF;
END $$;
`;

export async function ensureSmtpSchema(): Promise<void> {
  await prisma.$executeRawUnsafe(REPAIR_SQL);
  await prisma.$executeRawUnsafe(
    'ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "maxSendsPerCampaign" INTEGER NOT NULL DEFAULT 0'
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "smtpLimitMode" TEXT NOT NULL DEFAULT 'pause'`
  );
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CampaignSmtpSend" (
      "campaignId" TEXT NOT NULL,
      "smtpServerId" TEXT NOT NULL,
      "sentCount" INTEGER NOT NULL DEFAULT 0,
      CONSTRAINT "CampaignSmtpSend_pkey" PRIMARY KEY ("campaignId", "smtpServerId")
    )
  `);
  console.log('[schema] SMTP server table is ready');
}
