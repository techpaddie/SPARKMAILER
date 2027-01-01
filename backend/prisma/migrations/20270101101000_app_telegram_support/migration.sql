CREATE TABLE IF NOT EXISTS "AppSettings" (
  "id" TEXT NOT NULL,
  "telegramSupportUrl" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);
