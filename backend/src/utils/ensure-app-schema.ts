import { prisma } from './prisma';
import { APP_SETTINGS_ID, DEFAULT_TELEGRAM_SUPPORT_URL } from './telegram-support';

export async function ensureAppSchema(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "AppSettings" (
      "id" TEXT NOT NULL,
      "telegramSupportUrl" TEXT,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`ALTER TABLE "AppSettings" ADD COLUMN IF NOT EXISTS "telegramSupportUrl" TEXT`);
  await prisma.appSettings.upsert({
    where: { id: APP_SETTINGS_ID },
    create: { id: APP_SETTINGS_ID, telegramSupportUrl: DEFAULT_TELEGRAM_SUPPORT_URL },
    update: {},
  });
}
