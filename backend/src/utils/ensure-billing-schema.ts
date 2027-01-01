import { prisma } from './prisma';
import { backfillLicensePlans, seedDefaultPlans } from '../services/plan.service';
import { seedDefaultCryptoConfig } from '../services/billing.service';

/** Production images may not run Prisma migrate, so create billing tables on boot. */
export async function ensureBillingSchema(): Promise<void> {
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "planId" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "inboxIqOverride" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "customMaxEmailsPerDay" INTEGER`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "customMaxCampaignsPerDay" INTEGER`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "License" ADD COLUMN IF NOT EXISTS "planId" TEXT`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Plan" (
      "id" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "priceUsd" DECIMAL(12,2) NOT NULL,
      "durationDays" INTEGER NOT NULL DEFAULT 365,
      "maxEmailsPerDay" INTEGER NOT NULL,
      "maxCampaignsPerDay" INTEGER NOT NULL,
      "features" JSONB NOT NULL,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "highlighted" BOOLEAN NOT NULL DEFAULT false,
      "billingLabel" TEXT NOT NULL DEFAULT 'one-time',
      "description" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "Plan_code_key" ON "Plan"("code")`);

  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      CREATE TYPE "SubscriptionStatus" AS ENUM ('PENDING_PAYMENT', 'ACTIVE', 'EXPIRED', 'CANCELLED');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Subscription" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "planId" TEXT NOT NULL,
      "licenseId" TEXT,
      "status" "SubscriptionStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
      "startsAt" TIMESTAMP(3),
      "endsAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Subscription_userId_idx" ON "Subscription"("userId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Subscription_planId_idx" ON "Subscription"("planId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Subscription_status_idx" ON "Subscription"("status")`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CryptoCurrency" (
      "id" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "network" TEXT NOT NULL,
      "decimals" INTEGER NOT NULL DEFAULT 8,
      "contractAddress" TEXT,
      "explorerType" TEXT NOT NULL,
      "explorerBaseUrl" TEXT NOT NULL,
      "explorerApiKeyEnc" TEXT,
      "minConfirmations" INTEGER NOT NULL DEFAULT 1,
      "coingeckoId" TEXT,
      "enabled" BOOLEAN NOT NULL DEFAULT false,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CryptoCurrency_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "CryptoCurrency_code_network_key" ON "CryptoCurrency"("code", "network")`
  );
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoCurrency_enabled_idx" ON "CryptoCurrency"("enabled")`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CryptoWallet" (
      "id" TEXT NOT NULL,
      "currencyId" TEXT NOT NULL,
      "address" TEXT NOT NULL,
      "label" TEXT,
      "qrImageData" TEXT,
      "enabled" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CryptoWallet_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoWallet_currencyId_idx" ON "CryptoWallet"("currencyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoWallet_enabled_idx" ON "CryptoWallet"("enabled")`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "CryptoWallet" ADD COLUMN IF NOT EXISTS "qrImageData" TEXT`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PaymentSettings" (
      "id" TEXT NOT NULL,
      "invoiceTtlMinutes" INTEGER NOT NULL DEFAULT 45,
      "underpayTolerancePercent" DECIMAL(5,2) NOT NULL DEFAULT 1,
      "autoVerify" BOOLEAN NOT NULL DEFAULT true,
      "rateSource" TEXT NOT NULL DEFAULT 'coingecko',
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "PaymentSettings_pkey" PRIMARY KEY ("id")
    )
  `);

  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      CREATE TYPE "CryptoInvoiceStatus" AS ENUM ('PENDING', 'AWAITING_CONFIRMATIONS', 'PAID', 'EXPIRED', 'REJECTED', 'UNDERPAID');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CryptoInvoice" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "planId" TEXT NOT NULL,
      "subscriptionId" TEXT,
      "currencyId" TEXT NOT NULL,
      "walletId" TEXT,
      "walletAddress" TEXT NOT NULL,
      "priceUsd" DECIMAL(12,2) NOT NULL,
      "cryptoAmount" TEXT NOT NULL,
      "rateUsd" TEXT NOT NULL,
      "status" "CryptoInvoiceStatus" NOT NULL DEFAULT 'PENDING',
      "txHash" TEXT,
      "confirmations" INTEGER NOT NULL DEFAULT 0,
      "explorerPayload" JSONB,
      "expiresAt" TIMESTAMP(3) NOT NULL,
      "paidAt" TIMESTAMP(3),
      "verifiedAt" TIMESTAMP(3),
      "reviewNote" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CryptoInvoice_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "CryptoInvoice_txHash_key" ON "CryptoInvoice"("txHash")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoInvoice_userId_idx" ON "CryptoInvoice"("userId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoInvoice_status_idx" ON "CryptoInvoice"("status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CryptoInvoice_expiresAt_idx" ON "CryptoInvoice"("expiresAt")`);
  await prisma.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "CryptoInvoice_walletAddress_cryptoAmount_idx" ON "CryptoInvoice"("walletAddress", "cryptoAmount")`
  );

  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "User" ADD CONSTRAINT "User_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "License" ADD CONSTRAINT "License_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "License"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoWallet" ADD CONSTRAINT "CryptoWallet_currencyId_fkey" FOREIGN KEY ("currencyId") REFERENCES "CryptoCurrency"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoInvoice" ADD CONSTRAINT "CryptoInvoice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoInvoice" ADD CONSTRAINT "CryptoInvoice_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoInvoice" ADD CONSTRAINT "CryptoInvoice_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoInvoice" ADD CONSTRAINT "CryptoInvoice_currencyId_fkey" FOREIGN KEY ("currencyId") REFERENCES "CryptoCurrency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      ALTER TABLE "CryptoInvoice" ADD CONSTRAINT "CryptoInvoice_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "CryptoWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);

  await seedDefaultPlans();
  await seedDefaultCryptoConfig();
  await backfillLicensePlans();
}
