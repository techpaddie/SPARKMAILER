-- weight was added to the Prisma schema without a migration.
-- The other columns are repeated with IF NOT EXISTS so a database created
-- with db push, where the earlier alters were never recorded, can still be repaired.
ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "weight" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "sendDelayMs" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "maxSendsPerMinute" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "bulkSendEnabled" BOOLEAN NOT NULL DEFAULT true;
