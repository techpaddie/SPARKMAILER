ALTER TABLE "SmtpServer" ADD COLUMN IF NOT EXISTS "maxSendsPerCampaign" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "CampaignSmtpSend" (
  "campaignId" TEXT NOT NULL,
  "smtpServerId" TEXT NOT NULL,
  "sentCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "CampaignSmtpSend_pkey" PRIMARY KEY ("campaignId", "smtpServerId")
);
