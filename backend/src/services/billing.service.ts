import bcrypt from 'bcryptjs';
import type { CryptoInvoiceStatus, Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { licenseService } from './license.service';
import { entitlementsForUser, getPlanByCode, serializePlan } from './plan.service';
import { addUniqueDust, getUsdRate, usdToCryptoAmount } from './crypto-rate.service';
import { amountMeetsInvoice, verifyOnExplorer } from './crypto-explorer.service';

const SETTINGS_ID = 'singleton-payment-settings';

const DEFAULT_CURRENCIES = [
  {
    code: 'BTC',
    name: 'Bitcoin',
    network: 'BTC',
    decimals: 8,
    explorerType: 'mempool',
    explorerBaseUrl: 'https://mempool.space',
    minConfirmations: 1,
    coingeckoId: 'bitcoin',
    sortOrder: 1,
  },
  {
    code: 'ETH',
    name: 'Ethereum',
    network: 'ETH',
    decimals: 18,
    explorerType: 'etherscan',
    explorerBaseUrl: 'https://api.etherscan.io',
    minConfirmations: 3,
    coingeckoId: 'ethereum',
    sortOrder: 2,
  },
  {
    code: 'USDT',
    name: 'Tether USD (ERC-20)',
    network: 'ERC20',
    decimals: 6,
    contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    explorerType: 'etherscan',
    explorerBaseUrl: 'https://api.etherscan.io',
    minConfirmations: 3,
    coingeckoId: 'tether',
    sortOrder: 3,
  },
  {
    code: 'USDT',
    name: 'Tether USD (TRC-20)',
    network: 'TRC20',
    decimals: 6,
    contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    explorerType: 'trongrid',
    explorerBaseUrl: 'https://api.trongrid.io',
    minConfirmations: 1,
    coingeckoId: 'tether',
    sortOrder: 4,
  },
  {
    code: 'LTC',
    name: 'Litecoin',
    network: 'LTC',
    decimals: 8,
    explorerType: 'mempool',
    explorerBaseUrl: 'https://litecoinspace.org',
    minConfirmations: 2,
    coingeckoId: 'litecoin',
    sortOrder: 5,
  },
];

export async function getPaymentSettings() {
  return prisma.paymentSettings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID },
    update: {},
  });
}

export async function seedDefaultCryptoConfig(): Promise<void> {
  await getPaymentSettings();
  for (const currency of DEFAULT_CURRENCIES) {
    await prisma.cryptoCurrency.upsert({
      where: { code_network: { code: currency.code, network: currency.network } },
      create: { ...currency, enabled: false },
      update: {},
    });
  }
}

export async function listPublicPaymentMethods() {
  const currencies = await prisma.cryptoCurrency.findMany({
    where: { enabled: true, wallets: { some: { enabled: true } } },
    include: { wallets: { where: { enabled: true }, orderBy: { createdAt: 'asc' } } },
    orderBy: { sortOrder: 'asc' },
  });
  return {
    checkoutAvailable: currencies.length > 0,
    methods: currencies.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      network: c.network,
      decimals: c.decimals,
    })),
  };
}

function invoicePublic(invoice: {
  id: string;
  status: CryptoInvoiceStatus;
  walletAddress: string;
  cryptoAmount: string;
  priceUsd: Prisma.Decimal;
  rateUsd: string;
  expiresAt: Date;
  txHash: string | null;
  confirmations: number;
  paidAt: Date | null;
  reviewNote: string | null;
  plan: { code: string; name: string };
  currency: { code: string; name: string; network: string; decimals: number; minConfirmations: number };
  wallet?: { qrImageData: string | null } | null;
}) {
  return {
    id: invoice.id,
    status: invoice.status,
    walletAddress: invoice.walletAddress,
    qrImageData: invoice.wallet?.qrImageData ?? null,
    cryptoAmount: invoice.cryptoAmount,
    priceUsd: Number(invoice.priceUsd),
    rateUsd: invoice.rateUsd,
    expiresAt: invoice.expiresAt,
    txHash: invoice.txHash,
    confirmations: invoice.confirmations,
    paidAt: invoice.paidAt,
    reviewNote: invoice.reviewNote,
    plan: invoice.plan,
    currency: invoice.currency,
  };
}

const invoiceInclude = {
  plan: { select: { code: true, name: true } },
  currency: { select: { code: true, name: true, network: true, decimals: true, minConfirmations: true } },
  wallet: { select: { qrImageData: true } },
} as const;

export async function getInvoiceForUser(invoiceId: string, userId: string) {
  const invoice = await prisma.cryptoInvoice.findFirst({
    where: { id: invoiceId, userId },
    include: invoiceInclude,
  });
  return invoice ? invoicePublic(invoice) : null;
}

export async function getPendingInvoiceForUser(userId: string) {
  const invoice = await prisma.cryptoInvoice.findFirst({
    where: {
      userId,
      status: { in: ['PENDING', 'AWAITING_CONFIRMATIONS', 'UNDERPAID'] },
    },
    include: invoiceInclude,
    orderBy: { createdAt: 'desc' },
  });
  return invoice ? invoicePublic(invoice) : null;
}

async function pickWallet(currencyId: string) {
  return prisma.cryptoWallet.findFirst({
    where: { currencyId, enabled: true },
    orderBy: { createdAt: 'asc' },
  });
}

async function uniqueCryptoAmount(currencyId: string, walletAddress: string, baseAmount: string, decimals: number) {
  for (let i = 1; i <= 50; i += 1) {
    const candidate = addUniqueDust(baseAmount, decimals, i);
    const clash = await prisma.cryptoInvoice.findFirst({
      where: {
        currencyId,
        walletAddress,
        cryptoAmount: candidate,
        status: { in: ['PENDING', 'AWAITING_CONFIRMATIONS', 'UNDERPAID'] },
      },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
  return addUniqueDust(baseAmount, decimals, Date.now() % 1000);
}

export async function createCheckout(input: {
  email: string;
  password: string;
  name?: string;
  planCode: string;
  currencyId: string;
}) {
  const methods = await listPublicPaymentMethods();
  if (!methods.checkoutAvailable) {
    throw Object.assign(new Error('Crypto checkout is not configured yet. Please contact support.'), { status: 503 });
  }

  const plan = await getPlanByCode(input.planCode);
  if (!plan || !plan.isActive) {
    throw Object.assign(new Error('That plan is not available'), { status: 400 });
  }

  const currency = await prisma.cryptoCurrency.findFirst({
    where: { id: input.currencyId, enabled: true },
  });
  if (!currency) {
    throw Object.assign(new Error('That cryptocurrency is not available'), { status: 400 });
  }

  const wallet = await pickWallet(currency.id);
  if (!wallet) {
    throw Object.assign(new Error('No wallet is configured for that cryptocurrency'), { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw Object.assign(new Error('An account with this email already exists. Sign in to finish payment.'), { status: 400 });
  }

  const settings = await getPaymentSettings();
  const rateUsd = await getUsdRate(currency.coingeckoId, currency.code);
  const amountDecimals = Math.min(currency.decimals, 8);
  const baseAmount = usdToCryptoAmount(Number(plan.priceUsd), rateUsd, amountDecimals);
  const cryptoAmount = await uniqueCryptoAmount(currency.id, wallet.address, baseAmount, amountDecimals);
  const passwordHash = await bcrypt.hash(input.password, 12);
  const expiresAt = new Date(Date.now() + settings.invoiceTtlMinutes * 60_000);

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email,
        passwordHash,
        name: input.name || null,
        role: 'USER',
        status: 'ACTIVE',
        planId: plan.id,
      },
    });
    const subscription = await tx.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        status: 'PENDING_PAYMENT',
      },
    });
    const invoice = await tx.cryptoInvoice.create({
      data: {
        userId: user.id,
        planId: plan.id,
        subscriptionId: subscription.id,
        currencyId: currency.id,
        walletId: wallet.id,
        walletAddress: wallet.address,
        priceUsd: plan.priceUsd,
        cryptoAmount,
        rateUsd: String(rateUsd),
        expiresAt,
      },
      include: invoiceInclude,
    });
    return { user, invoice };
  });

  return {
    user: {
      id: created.user.id,
      email: created.user.email,
      name: created.user.name,
      role: created.user.role,
      licenseId: created.user.licenseId,
      planId: created.user.planId,
    },
    invoice: invoicePublic(created.invoice),
    plan: serializePlan(plan),
  };
}

export async function activatePaidInvoice(invoiceId: string, note?: string) {
  const invoice = await prisma.cryptoInvoice.findUnique({
    where: { id: invoiceId },
    include: { plan: true, user: true, subscription: true },
  });
  if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  if (invoice.status === 'PAID' && invoice.user.licenseId) {
    return invoice;
  }

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + invoice.plan.durationDays);

  const license = invoice.user.licenseId
    ? await prisma.license.update({
        where: { id: invoice.user.licenseId },
        data: {
          planId: invoice.planId,
          expiresAt,
          maxEmailsPerDay: invoice.plan.maxEmailsPerDay,
          maxCampaignsPerDay: invoice.plan.maxCampaignsPerDay,
          status: 'ACTIVE',
        },
      })
    : await licenseService.create({
        expiresAt,
        maxEmailsPerDay: invoice.plan.maxEmailsPerDay,
        maxCampaignsPerDay: invoice.plan.maxCampaignsPerDay,
        assignedEmail: invoice.user.email,
        notes: `Paid ${invoice.plan.code} via crypto invoice ${invoice.id}`,
        planId: invoice.planId,
      });

  await prisma.$transaction([
    prisma.user.update({
      where: { id: invoice.userId },
      data: { licenseId: license.id, planId: invoice.planId },
    }),
    prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'PAID',
        paidAt: new Date(),
        verifiedAt: new Date(),
        reviewNote: note ?? invoice.reviewNote,
      },
    }),
    prisma.subscription.updateMany({
      where: { userId: invoice.userId, status: 'PENDING_PAYMENT' },
      data: {
        status: 'ACTIVE',
        licenseId: license.id,
        planId: invoice.planId,
        startsAt: new Date(),
        endsAt: expiresAt,
      },
    }),
  ]);

  return prisma.cryptoInvoice.findUniqueOrThrow({
    where: { id: invoice.id },
    include: invoiceInclude,
  });
}

export async function submitInvoiceTx(invoiceId: string, userId: string, txHash: string) {
  const invoice = await prisma.cryptoInvoice.findFirst({
    where: { id: invoiceId, userId },
    include: { currency: true, plan: true },
  });
  if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  if (invoice.status === 'PAID') {
    return { invoice: await getInvoiceForUser(invoice.id, userId), activated: true };
  }
  if (invoice.status === 'REJECTED') {
    throw Object.assign(new Error('This invoice was rejected. Contact support.'), { status: 400 });
  }
  if (invoice.expiresAt < new Date() && invoice.status === 'PENDING') {
    await prisma.cryptoInvoice.update({ where: { id: invoice.id }, data: { status: 'EXPIRED' } });
    throw Object.assign(new Error('This invoice has expired. Start checkout again.'), { status: 400 });
  }

  const normalizedHash = txHash.trim();
  if (normalizedHash.length < 8) {
    throw Object.assign(new Error('Enter a valid transaction hash'), { status: 400 });
  }

  const reused = await prisma.cryptoInvoice.findFirst({
    where: { txHash: normalizedHash, id: { not: invoice.id } },
    select: { id: true },
  });
  if (reused) {
    throw Object.assign(new Error('This transaction hash was already used'), { status: 400 });
  }

  const settings = await getPaymentSettings();
  await prisma.cryptoInvoice.update({
    where: { id: invoice.id },
    data: { txHash: normalizedHash },
  });

  if (!settings.autoVerify) {
    const updated = await prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: { status: 'AWAITING_CONFIRMATIONS', reviewNote: 'Waiting for admin review' },
      include: invoiceInclude,
    });
    return { invoice: invoicePublic(updated), activated: false };
  }

  return verifyInvoicePayment(invoice.id);
}

export async function verifyInvoicePayment(invoiceId: string) {
  const invoice = await prisma.cryptoInvoice.findUnique({
    where: { id: invoiceId },
    include: { currency: true, plan: true },
  });
  if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  if (invoice.status === 'PAID') {
    const paid = await prisma.cryptoInvoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: invoiceInclude,
    });
    return { invoice: invoicePublic(paid), activated: true };
  }
  if (!invoice.txHash) {
    throw Object.assign(new Error('No transaction hash submitted yet'), { status: 400 });
  }

  const result = await verifyOnExplorer(invoice.currency, invoice.txHash, invoice.walletAddress);
  if (result.error && !result.found) {
    const updated = await prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'AWAITING_CONFIRMATIONS',
        explorerPayload: { error: result.error },
        reviewNote: result.error,
      },
      include: invoiceInclude,
    });
    return { invoice: invoicePublic(updated), activated: false, pending: true, error: result.error };
  }
  if (!result.found) {
    throw Object.assign(new Error('Transaction was not found on the explorer yet. Wait a moment and try again.'), { status: 400 });
  }
  if (!result.success || result.receivedSmallest == null) {
    await prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: { status: 'REJECTED', explorerPayload: result.raw as Prisma.InputJsonValue, reviewNote: 'Payment did not match this invoice' },
    });
    throw Object.assign(new Error('The transaction did not pay the configured wallet for this invoice'), { status: 400 });
  }

  const settings = await getPaymentSettings();
  const paidEnough = amountMeetsInvoice(
    result.receivedSmallest,
    invoice.cryptoAmount,
    invoice.currency.decimals,
    Number(settings.underpayTolerancePercent)
  );
  if (!paidEnough) {
    const updated = await prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'UNDERPAID',
        confirmations: result.confirmations,
        explorerPayload: result.raw as Prisma.InputJsonValue,
        reviewNote: 'Received amount is below the invoice total',
      },
      include: invoiceInclude,
    });
    return { invoice: invoicePublic(updated), activated: false };
  }

  if (result.confirmations < invoice.currency.minConfirmations) {
    const updated = await prisma.cryptoInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'AWAITING_CONFIRMATIONS',
        confirmations: result.confirmations,
        explorerPayload: result.raw as Prisma.InputJsonValue,
        verifiedAt: new Date(),
      },
      include: invoiceInclude,
    });
    return { invoice: invoicePublic(updated), activated: false, pending: true };
  }

  await activatePaidInvoice(invoice.id);
  const paid = await prisma.cryptoInvoice.findUniqueOrThrow({
    where: { id: invoice.id },
    include: invoiceInclude,
  });
  return { invoice: invoicePublic(paid), activated: true };
}

export async function userBillingState(userId: string) {
  const [pendingInvoice, entitlements] = await Promise.all([
    getPendingInvoiceForUser(userId),
    entitlementsForUser(userId),
  ]);
  return { pendingInvoice, ...entitlements };
}
