import { Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../utils/prisma';
import { encrypt } from '../../utils/crypto';
import type { AuthenticatedRequest } from '../../middleware/types';
import { getPaymentSettings, activatePaidInvoice, verifyInvoicePayment } from '../../services/billing.service';
import {
  applyPlanLimitsToSubscribers,
  defaultPublicFeatureItems,
  mergePlanFeatures,
  sanitizePublicFeatureItems,
  sanitizePublicFeatureLabels,
  serializePlan,
} from '../../services/plan.service';
import { assignPlanToUser, updateUserAccess } from '../../services/subscription-admin.service';
import { parseWalletQrDataUrl } from '../../utils/wallet-qr';

function formatZodError(err: z.ZodError): string {
  const first = err.errors[0];
  if (first) {
    const path = first.path.join('.');
    return path ? `${path}: ${first.message}` : first.message;
  }
  return 'Validation failed';
}

function publicCurrency(currency: {
  id: string;
  code: string;
  name: string;
  network: string;
  decimals: number;
  contractAddress: string | null;
  explorerType: string;
  explorerBaseUrl: string;
  explorerApiKeyEnc: string | null;
  minConfirmations: number;
  coingeckoId: string | null;
  enabled: boolean;
  sortOrder: number;
  wallets?: Array<{ id: string; address: string; label: string | null; qrImageData?: string | null; enabled: boolean }>;
}) {
  return {
    id: currency.id,
    code: currency.code,
    name: currency.name,
    network: currency.network,
    decimals: currency.decimals,
    contractAddress: currency.contractAddress,
    explorerType: currency.explorerType,
    explorerBaseUrl: currency.explorerBaseUrl,
    hasApiKey: Boolean(currency.explorerApiKeyEnc),
    minConfirmations: currency.minConfirmations,
    coingeckoId: currency.coingeckoId,
    enabled: currency.enabled,
    sortOrder: currency.sortOrder,
    wallets: (currency.wallets ?? []).map((wallet) => ({
      id: wallet.id,
      address: wallet.address,
      label: wallet.label,
      qrImageData: wallet.qrImageData ?? null,
      enabled: wallet.enabled,
    })),
  };
}

function normalizeExplorerUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const currencyFields = {
  code: z.string().trim().min(2).max(16),
  name: z.string().trim().min(2).max(80),
  network: z.string().trim().min(2).max(24),
  decimals: z.coerce.number().int().min(0).max(18),
  contractAddress: z.string().trim().optional().nullable(),
  explorerType: z.enum(['mempool', 'etherscan', 'evm_rpc', 'trongrid']),
  explorerBaseUrl: z.string().trim().min(4).transform(normalizeExplorerUrl).pipe(z.string().url()),
  explorerApiKey: z.string().optional(),
  minConfirmations: z.coerce.number().int().min(0).max(100),
  coingeckoId: z.string().trim().optional().nullable(),
  enabled: z.boolean().optional(),
  sortOrder: z.coerce.number().int().optional(),
};

const currencySchema = z.object({
  ...currencyFields,
  decimals: currencyFields.decimals.optional().default(8),
  minConfirmations: currencyFields.minConfirmations.optional().default(1),
});

const currencyUpdateSchema = z.object(currencyFields).partial();

const walletSchema = z.object({
  currencyId: z.string().uuid(),
  address: z.string().trim().min(8).max(128),
  label: z.string().trim().max(80).optional().nullable(),
  enabled: z.boolean().optional(),
});

const settingsSchema = z.object({
  invoiceTtlMinutes: z.coerce.number().int().min(10).max(24 * 60),
  underpayTolerancePercent: z.coerce.number().min(0).max(25),
  autoVerify: z.boolean(),
  rateSource: z.string().trim().min(2).max(40).optional(),
});

const planFeatureItemSchema = z.object({
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
});

const planUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  priceUsd: z.coerce.number().positive().optional(),
  durationDays: z.coerce.number().int().min(1).max(3650).optional(),
  maxEmailsPerDay: z.coerce.number().int().min(1).max(1000000).optional(),
  maxCampaignsPerDay: z.coerce.number().int().min(1).max(1000).optional(),
  isActive: z.boolean().optional(),
  highlighted: z.boolean().optional(),
  billingLabel: z.string().trim().max(40).optional(),
  description: z.string().trim().max(300).optional().nullable(),
  inboxIq: z.enum(['none', 'standard', 'full']).optional(),
  sparkmailer: z.boolean().optional(),
  publicFeatureItems: z.array(planFeatureItemSchema).max(24).optional(),
  publicFeatures: z.array(z.string().trim().min(1).max(120)).max(24).optional(),
  sortOrder: z.coerce.number().int().optional(),
  applyLimitsToUsers: z.boolean().optional(),
});

const planCreateSchema = z.object({
  code: z.string().trim().min(2).max(32).transform((s) => s.toUpperCase().replace(/[^A-Z0-9_]/g, '_')),
  name: z.string().trim().min(2).max(80),
  priceUsd: z.coerce.number().positive(),
  durationDays: z.coerce.number().int().min(1).max(3650).default(365),
  maxEmailsPerDay: z.coerce.number().int().min(1).max(1000000),
  maxCampaignsPerDay: z.coerce.number().int().min(1).max(1000),
  inboxIq: z.enum(['none', 'standard', 'full']).default('standard'),
  sparkmailer: z.boolean().optional(),
  publicFeatureItems: z.array(planFeatureItemSchema).max(24).optional(),
  publicFeatures: z.array(z.string().trim().min(1).max(120)).max(24).optional(),
  isActive: z.boolean().optional(),
  highlighted: z.boolean().optional(),
  billingLabel: z.string().trim().max(40).optional(),
  description: z.string().trim().max(300).optional().nullable(),
  sortOrder: z.coerce.number().int().optional(),
});

const assignPlanSchema = z.object({
  planId: z.string().uuid().optional(),
  planCode: z.string().trim().optional(),
  resetCustomLimits: z.boolean().optional(),
  extendExpiry: z.boolean().optional(),
});

const userAccessSchema = z.object({
  inboxIqOverride: z.enum(['none', 'standard', 'full']).nullable().optional(),
  customMaxEmailsPerDay: z.coerce.number().int().min(1).max(1000000).nullable().optional(),
  customMaxCampaignsPerDay: z.coerce.number().int().min(1).max(1000).nullable().optional(),
  maxEmailsPerDay: z.coerce.number().int().min(1).max(1000000).optional(),
  maxCampaignsPerDay: z.coerce.number().int().min(1).max(1000).optional(),
});

export async function listAdminPlans(_req: AuthenticatedRequest, res: Response) {
  const plans = await prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } });
  res.json(plans.map(serializePlan));
}

export async function updateAdminPlan(req: AuthenticatedRequest, res: Response) {
  const parsed = planUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const existing = await prisma.plan.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  const nextPlanSource = {
    maxEmailsPerDay: parsed.data.maxEmailsPerDay ?? existing.maxEmailsPerDay,
    maxCampaignsPerDay: parsed.data.maxCampaignsPerDay ?? existing.maxCampaignsPerDay,
    durationDays: parsed.data.durationDays ?? existing.durationDays,
    inboxIq: parsed.data.inboxIq ?? 'standard',
  };
  const shouldUpdateFeatures =
    parsed.data.inboxIq != null ||
    parsed.data.sparkmailer != null ||
    parsed.data.publicFeatureItems != null ||
    parsed.data.publicFeatures != null;
  const features = shouldUpdateFeatures
    ? mergePlanFeatures(
        existing.features,
        {
          inboxIq: parsed.data.inboxIq,
          sparkmailer: parsed.data.sparkmailer,
          publicFeatureItems: parsed.data.publicFeatureItems
            ? sanitizePublicFeatureItems(parsed.data.publicFeatureItems) ?? []
            : undefined,
          publicFeatures: parsed.data.publicFeatures
            ? sanitizePublicFeatureLabels(parsed.data.publicFeatures) ?? []
            : undefined,
        },
        nextPlanSource
      )
    : undefined;
  const plan = await prisma.plan.update({
    where: { id: existing.id },
    data: {
      name: parsed.data.name,
      priceUsd: parsed.data.priceUsd,
      durationDays: parsed.data.durationDays,
      maxEmailsPerDay: parsed.data.maxEmailsPerDay,
      maxCampaignsPerDay: parsed.data.maxCampaignsPerDay,
      isActive: parsed.data.isActive,
      highlighted: parsed.data.highlighted,
      billingLabel: parsed.data.billingLabel,
      description: parsed.data.description,
      sortOrder: parsed.data.sortOrder,
      ...(features ? { features } : {}),
    },
  });
  if (parsed.data.applyLimitsToUsers !== false) {
    await applyPlanLimitsToSubscribers(plan.id);
  }
  res.json(serializePlan(plan));
}

export async function createAdminPlan(req: AuthenticatedRequest, res: Response) {
  const parsed = planCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const existing = await prisma.plan.findUnique({ where: { code: parsed.data.code } });
  if (existing) {
    res.status(400).json({ error: 'A plan with that code already exists' });
    return;
  }
  const plan = await prisma.plan.create({
    data: {
      code: parsed.data.code,
      name: parsed.data.name,
      priceUsd: parsed.data.priceUsd,
      durationDays: parsed.data.durationDays,
      maxEmailsPerDay: parsed.data.maxEmailsPerDay,
      maxCampaignsPerDay: parsed.data.maxCampaignsPerDay,
      features: mergePlanFeatures(
        null,
        {
          inboxIq: parsed.data.inboxIq,
          sparkmailer: parsed.data.sparkmailer ?? true,
          publicFeatureItems: parsed.data.publicFeatureItems
            ? sanitizePublicFeatureItems(parsed.data.publicFeatureItems) ?? []
            : parsed.data.publicFeatures
              ? undefined
              : defaultPublicFeatureItems({
                  maxEmailsPerDay: parsed.data.maxEmailsPerDay,
                  maxCampaignsPerDay: parsed.data.maxCampaignsPerDay,
                  durationDays: parsed.data.durationDays,
                  inboxIq: parsed.data.inboxIq,
                  sparkmailer: parsed.data.sparkmailer ?? true,
                }),
          publicFeatures: parsed.data.publicFeatures
            ? sanitizePublicFeatureLabels(parsed.data.publicFeatures) ?? []
            : undefined,
        },
        {
          maxEmailsPerDay: parsed.data.maxEmailsPerDay,
          maxCampaignsPerDay: parsed.data.maxCampaignsPerDay,
          durationDays: parsed.data.durationDays,
          inboxIq: parsed.data.inboxIq,
          sparkmailer: parsed.data.sparkmailer ?? true,
        }
      ),
      isActive: parsed.data.isActive ?? true,
      highlighted: parsed.data.highlighted ?? false,
      billingLabel: parsed.data.billingLabel ?? 'one-time',
      description: parsed.data.description ?? null,
      sortOrder: parsed.data.sortOrder ?? 99,
    },
  });
  res.status(201).json(serializePlan(plan));
}

export async function deleteAdminPlan(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.plan.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { users: true, licenses: true, subscriptions: true, invoices: true } } },
  });
  if (!existing) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  if (existing._count.users + existing._count.licenses + existing._count.invoices > 0) {
    const plan = await prisma.plan.update({
      where: { id: existing.id },
      data: { isActive: false },
    });
    res.json({ ...serializePlan(plan), deactivated: true });
    return;
  }
  await prisma.plan.delete({ where: { id: existing.id } });
  res.json({ success: true });
}

export async function assignUserPlan(req: AuthenticatedRequest, res: Response) {
  const parsed = assignPlanSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const plan = parsed.data.planId
    ? await prisma.plan.findUnique({ where: { id: parsed.data.planId } })
    : parsed.data.planCode
      ? await prisma.plan.findUnique({ where: { code: parsed.data.planCode.toUpperCase() } })
      : null;
  if (!plan) {
    res.status(400).json({ error: 'Plan is required' });
    return;
  }
  try {
    await assignPlanToUser(req.params.id, plan.id, {
      resetCustomLimits: parsed.data.resetCustomLimits,
      extendExpiry: parsed.data.extendExpiry,
    });
    res.json({ success: true });
  } catch (err) {
    const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 500;
    res.status(status || 500).json({ error: err instanceof Error ? err.message : 'Could not assign plan' });
  }
}

export async function updateUserAccountAccess(req: AuthenticatedRequest, res: Response) {
  const parsed = userAccessSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  try {
    await updateUserAccess(req.params.id, parsed.data);
    res.json({ success: true });
  } catch (err) {
    const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 500;
    res.status(status || 500).json({ error: err instanceof Error ? err.message : 'Could not update user access' });
  }
}

async function loadCurrencies() {
  try {
    return await prisma.cryptoCurrency.findMany({
      include: { wallets: { orderBy: { createdAt: 'asc' } } },
      orderBy: { sortOrder: 'asc' },
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
    if (code === 'P2021' || code === 'P2022') {
      const { ensureBillingSchema } = await import('../../utils/ensure-billing-schema');
      await ensureBillingSchema();
      return prisma.cryptoCurrency.findMany({
        include: { wallets: { orderBy: { createdAt: 'asc' } } },
        orderBy: { sortOrder: 'asc' },
      });
    }
    throw err;
  }
}

export async function listCurrencies(_req: AuthenticatedRequest, res: Response) {
  const currencies = await loadCurrencies();
  res.json(currencies.map(publicCurrency));
}

export async function createCurrency(req: AuthenticatedRequest, res: Response) {
  const parsed = currencySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const data = parsed.data;
  try {
    const created = await prisma.cryptoCurrency.create({
      data: {
        code: data.code.toUpperCase(),
        name: data.name,
        network: data.network.toUpperCase(),
        decimals: data.decimals ?? 8,
        contractAddress: data.contractAddress || null,
        explorerType: data.explorerType,
        explorerBaseUrl: data.explorerBaseUrl.replace(/\/$/, ''),
        explorerApiKeyEnc: data.explorerApiKey ? encrypt(data.explorerApiKey) : null,
        minConfirmations: data.minConfirmations ?? 1,
        coingeckoId: data.coingeckoId || null,
        enabled: data.enabled ?? false,
        sortOrder: data.sortOrder ?? 99,
      },
      include: { wallets: true },
    });
    res.status(201).json(publicCurrency(created));
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
    if (code === 'P2002') {
      res.status(409).json({ error: 'That currency and network combination already exists' });
      return;
    }
    if (code === 'P2021' || code === 'P2022') {
      const { ensureBillingSchema } = await import('../../utils/ensure-billing-schema');
      await ensureBillingSchema();
      try {
        const created = await prisma.cryptoCurrency.create({
          data: {
            code: data.code.toUpperCase(),
            name: data.name,
            network: data.network.toUpperCase(),
            decimals: data.decimals ?? 8,
            contractAddress: data.contractAddress || null,
            explorerType: data.explorerType,
            explorerBaseUrl: data.explorerBaseUrl.replace(/\/$/, ''),
            explorerApiKeyEnc: data.explorerApiKey ? encrypt(data.explorerApiKey) : null,
            minConfirmations: data.minConfirmations ?? 1,
            coingeckoId: data.coingeckoId || null,
            enabled: data.enabled ?? false,
            sortOrder: data.sortOrder ?? 99,
          },
          include: { wallets: true },
        });
        res.status(201).json(publicCurrency(created));
        return;
      } catch (retryErr) {
        const retryCode = retryErr && typeof retryErr === 'object' && 'code' in retryErr ? String((retryErr as { code?: unknown }).code ?? '') : '';
        if (retryCode === 'P2002') {
          res.status(409).json({ error: 'That currency and network combination already exists' });
          return;
        }
        throw retryErr;
      }
    }
    throw err;
  }
}

export async function updateCurrency(req: AuthenticatedRequest, res: Response) {
  const parsed = currencyUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const existing = await prisma.cryptoCurrency.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Currency not found' });
    return;
  }
  const data = parsed.data;
  const updated = await prisma.cryptoCurrency.update({
    where: { id: existing.id },
    data: {
      code: data.code ? data.code.toUpperCase() : undefined,
      name: data.name,
      network: data.network ? data.network.toUpperCase() : undefined,
      decimals: data.decimals,
      contractAddress: data.contractAddress === undefined ? undefined : data.contractAddress || null,
      explorerType: data.explorerType,
      explorerBaseUrl: data.explorerBaseUrl,
      explorerApiKeyEnc: data.explorerApiKey ? encrypt(data.explorerApiKey) : undefined,
      minConfirmations: data.minConfirmations,
      coingeckoId: data.coingeckoId === undefined ? undefined : data.coingeckoId || null,
      enabled: data.enabled,
      sortOrder: data.sortOrder,
    },
    include: { wallets: true },
  });
  res.json(publicCurrency(updated));
}

export async function deleteCurrency(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.cryptoCurrency.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { invoices: true } } },
  });
  if (!existing) {
    res.status(404).json({ error: 'Currency not found' });
    return;
  }
  if (existing._count.invoices > 0) {
    res.status(400).json({ error: 'This currency has invoices. Disable it instead of deleting.' });
    return;
  }
  await prisma.cryptoCurrency.delete({ where: { id: existing.id } });
  res.json({ success: true });
}

export async function createWallet(req: AuthenticatedRequest, res: Response) {
  const parsed = walletSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const currency = await prisma.cryptoCurrency.findUnique({ where: { id: parsed.data.currencyId } });
  if (!currency) {
    res.status(404).json({ error: 'Currency not found' });
    return;
  }
  const wallet = await prisma.cryptoWallet.create({
    data: {
      currencyId: parsed.data.currencyId,
      address: parsed.data.address,
      label: parsed.data.label || null,
      enabled: parsed.data.enabled ?? true,
    },
  });
  res.status(201).json(wallet);
}

export async function updateWallet(req: AuthenticatedRequest, res: Response) {
  const parsed = walletSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const existing = await prisma.cryptoWallet.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Wallet not found' });
    return;
  }
  const wallet = await prisma.cryptoWallet.update({
    where: { id: existing.id },
    data: {
      address: parsed.data.address,
      label: parsed.data.label === undefined ? undefined : parsed.data.label || null,
      enabled: parsed.data.enabled,
    },
  });
  res.json(wallet);
}

export async function deleteWallet(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.cryptoWallet.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Wallet not found' });
    return;
  }
  await prisma.cryptoWallet.delete({ where: { id: existing.id } });
  res.json({ success: true });
}

export async function uploadWalletQr(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.cryptoWallet.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Wallet not found' });
    return;
  }
  try {
    const qrImageData = parseWalletQrDataUrl(req.body?.dataUrl ?? req.body?.qrImageData);
    const wallet = await prisma.cryptoWallet.update({
      where: { id: existing.id },
      data: { qrImageData },
    });
    res.json({
      id: wallet.id,
      address: wallet.address,
      label: wallet.label,
      qrImageData: wallet.qrImageData,
      enabled: wallet.enabled,
    });
  } catch (err) {
    const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 500;
    res.status(status || 500).json({ error: err instanceof Error ? err.message : 'Could not save QR code' });
  }
}

export async function deleteWalletQr(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.cryptoWallet.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Wallet not found' });
    return;
  }
  const wallet = await prisma.cryptoWallet.update({
    where: { id: existing.id },
    data: { qrImageData: null },
  });
  res.json({
    id: wallet.id,
    address: wallet.address,
    label: wallet.label,
    qrImageData: wallet.qrImageData,
    enabled: wallet.enabled,
  });
}

export async function getAdminPaymentSettings(_req: AuthenticatedRequest, res: Response) {
  const settings = await getPaymentSettings();
  res.json({
    invoiceTtlMinutes: settings.invoiceTtlMinutes,
    underpayTolerancePercent: Number(settings.underpayTolerancePercent),
    autoVerify: settings.autoVerify,
    rateSource: settings.rateSource,
    updatedAt: settings.updatedAt,
  });
}

export async function updateAdminPaymentSettings(req: AuthenticatedRequest, res: Response) {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  const settings = await prisma.paymentSettings.upsert({
    where: { id: 'singleton-payment-settings' },
    create: {
      id: 'singleton-payment-settings',
      invoiceTtlMinutes: parsed.data.invoiceTtlMinutes,
      underpayTolerancePercent: parsed.data.underpayTolerancePercent,
      autoVerify: parsed.data.autoVerify,
      rateSource: parsed.data.rateSource ?? 'coingecko',
    },
    update: {
      invoiceTtlMinutes: parsed.data.invoiceTtlMinutes,
      underpayTolerancePercent: parsed.data.underpayTolerancePercent,
      autoVerify: parsed.data.autoVerify,
      rateSource: parsed.data.rateSource ?? 'coingecko',
    },
  });
  res.json({
    invoiceTtlMinutes: settings.invoiceTtlMinutes,
    underpayTolerancePercent: Number(settings.underpayTolerancePercent),
    autoVerify: settings.autoVerify,
    rateSource: settings.rateSource,
    updatedAt: settings.updatedAt,
  });
}

export async function listInvoices(req: AuthenticatedRequest, res: Response) {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const invoices = await prisma.cryptoInvoice.findMany({
    where: status ? { status: status as never } : undefined,
    include: {
      user: { select: { id: true, email: true, name: true } },
      plan: { select: { code: true, name: true } },
      currency: { select: { code: true, network: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
  res.json(
    invoices.map((invoice) => ({
      id: invoice.id,
      status: invoice.status,
      walletAddress: invoice.walletAddress,
      cryptoAmount: invoice.cryptoAmount,
      priceUsd: Number(invoice.priceUsd),
      txHash: invoice.txHash,
      confirmations: invoice.confirmations,
      expiresAt: invoice.expiresAt,
      paidAt: invoice.paidAt,
      reviewNote: invoice.reviewNote,
      createdAt: invoice.createdAt,
      user: invoice.user,
      plan: invoice.plan,
      currency: invoice.currency,
    }))
  );
}

export async function retryInvoice(req: AuthenticatedRequest, res: Response) {
  try {
    const result = await verifyInvoicePayment(req.params.id);
    res.json(result);
  } catch (err) {
    const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 500;
    res.status(status || 500).json({ error: err instanceof Error ? err.message : 'Verification failed' });
  }
}

export async function confirmInvoice(req: AuthenticatedRequest, res: Response) {
  try {
    const paid = await activatePaidInvoice(req.params.id, 'Confirmed by admin');
    res.json({ invoice: paid, activated: true });
  } catch (err) {
    const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 500;
    res.status(status || 500).json({ error: err instanceof Error ? err.message : 'Could not confirm invoice' });
  }
}

export async function rejectInvoice(req: AuthenticatedRequest, res: Response) {
  const existing = await prisma.cryptoInvoice.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  if (existing.status === 'PAID') {
    res.status(400).json({ error: 'Paid invoices cannot be rejected' });
    return;
  }
  const note = typeof req.body?.note === 'string' ? req.body.note : 'Rejected by admin';
  const invoice = await prisma.cryptoInvoice.update({
    where: { id: existing.id },
    data: { status: 'REJECTED', reviewNote: note },
  });
  res.json(invoice);
}
