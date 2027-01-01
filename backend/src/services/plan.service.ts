import { prisma } from '../utils/prisma';
import type { Plan, Prisma } from '@prisma/client';

export type PlanFeatureItem = {
  key: string;
  label: string;
  enabled: boolean;
};

export type PlanFeatures = {
  inboxIq: 'none' | 'standard' | 'full';
  sparkmailer: boolean;
  publicFeatures: string[];
  publicFeatureItems: PlanFeatureItem[];
};

type PlanFeatureSource = {
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  durationDays: number;
  inboxIq: PlanFeatures['inboxIq'];
  sparkmailer?: boolean;
};

const FEATURE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const MAX_PUBLIC_FEATURES = 24;
const MAX_FEATURE_LABEL = 120;

export function defaultPublicFeatureItems(plan: PlanFeatureSource): PlanFeatureItem[] {
  const months = Math.max(1, Math.round(plan.durationDays / 30));
  const inboxLabel =
    plan.inboxIq === 'full' ? 'Full InboxIQ access' : plan.inboxIq === 'none' ? 'InboxIQ not included' : 'InboxIQ standard access';
  return [
    { key: 'license', label: 'License key access', enabled: true },
    { key: 'emails', label: `0–${plan.maxEmailsPerDay.toLocaleString('en-US')} emails per day`, enabled: true },
    { key: 'campaigns', label: `${plan.maxCampaignsPerDay} campaigns per day`, enabled: false },
    { key: 'duration', label: `Valid for ${months} months`, enabled: true },
    { key: 'inboxIq', label: inboxLabel, enabled: plan.inboxIq !== 'none' },
    { key: 'sparkmailer', label: 'SparkMailer campaign sending', enabled: false },
    { key: 'smtp', label: 'SMTP rotation', enabled: false },
    { key: 'tracking', label: 'Open, click, and bounce tracking', enabled: false },
    { key: 'lists', label: 'Lists, leads, and templates', enabled: false },
    { key: 'support', label: 'Ticket support', enabled: false },
  ];
}

export function sanitizePublicFeatureItems(raw: unknown): PlanFeatureItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: PlanFeatureItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const value = entry as Record<string, unknown>;
    const key = typeof value.key === 'string' ? value.key.trim() : '';
    const label = typeof value.label === 'string' ? value.label.trim().slice(0, MAX_FEATURE_LABEL) : '';
    if (!FEATURE_KEY_RE.test(key) || !label || seen.has(key)) continue;
    seen.add(key);
    items.push({ key, label, enabled: value.enabled !== false });
    if (items.length >= MAX_PUBLIC_FEATURES) break;
  }
  return items;
}

export function sanitizePublicFeatureLabels(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const label = typeof entry === 'string' ? entry.trim().slice(0, MAX_FEATURE_LABEL) : '';
    const fingerprint = label.toLowerCase();
    if (!label || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    labels.push(label);
    if (labels.length >= MAX_PUBLIC_FEATURES) break;
  }
  return labels;
}

export function itemsFromPublicFeatureLabels(labels: string[]): PlanFeatureItem[] {
  return labels.map((label, index) => ({
    key: `custom_${index + 1}`,
    label,
    enabled: true,
  }));
}

export function enabledPublicFeatureLabels(items: PlanFeatureItem[]): string[] {
  return items.filter((item) => item.enabled).map((item) => item.label);
}

export const DEFAULT_PLANS: Array<{
  code: string;
  name: string;
  priceUsd: string;
  durationDays: number;
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  features: PlanFeatures;
  isActive: boolean;
  sortOrder: number;
  highlighted: boolean;
  billingLabel: string;
  description: string;
}> = [
  {
    code: 'POPULAR',
    name: 'Popular',
    priceUsd: '100.00',
    durationDays: 365,
    maxEmailsPerDay: 2000,
    maxCampaignsPerDay: 10,
    features: {
      inboxIq: 'standard',
      sparkmailer: true,
      publicFeatures: [],
      publicFeatureItems: [],
    },
    isActive: true,
    sortOrder: 1,
    highlighted: false,
    billingLabel: 'one-time',
    description: 'License access for up to 2,000 emails per day.',
  },
  {
    code: 'PRO',
    name: 'Pro',
    priceUsd: '250.00',
    durationDays: 365,
    maxEmailsPerDay: 5000,
    maxCampaignsPerDay: 25,
    features: {
      inboxIq: 'full',
      sparkmailer: true,
      publicFeatures: [],
      publicFeatureItems: [],
    },
    isActive: true,
    sortOrder: 2,
    highlighted: true,
    billingLabel: 'one-time',
    description: 'Full SparkMailer and InboxIQ access, including Enterprise InboxIQ features.',
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise',
    priceUsd: '500.00',
    durationDays: 365,
    maxEmailsPerDay: 10000,
    maxCampaignsPerDay: 50,
    features: {
      inboxIq: 'full',
      sparkmailer: true,
      publicFeatures: [],
      publicFeatureItems: [],
    },
    isActive: true,
    sortOrder: 3,
    highlighted: false,
    billingLabel: '/ 12 months',
    description: 'Highest sending limits with full InboxIQ access.',
  },
];

export function parsePlanFeatures(
  raw: Prisma.JsonValue | null | undefined,
  plan?: PlanFeatureSource
): PlanFeatures {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const inboxIq = value.inboxIq === 'full' || value.inboxIq === 'standard' || value.inboxIq === 'none' ? value.inboxIq : 'standard';
  const sparkmailer = value.sparkmailer !== false;
  const source: PlanFeatureSource = plan ?? {
    maxEmailsPerDay: 0,
    maxCampaignsPerDay: 0,
    durationDays: 365,
    inboxIq,
    sparkmailer,
  };
  const storedItems = sanitizePublicFeatureItems(value.publicFeatureItems);
  const storedLabels = sanitizePublicFeatureLabels(value.publicFeatures);
  const publicFeatureItems =
    storedItems ??
    (storedLabels ? itemsFromPublicFeatureLabels(storedLabels) : defaultPublicFeatureItems({ ...source, inboxIq, sparkmailer }));
  return {
    inboxIq,
    sparkmailer,
    publicFeatureItems,
    publicFeatures: enabledPublicFeatureLabels(publicFeatureItems),
  };
}

export function mergePlanFeatures(
  existing: Prisma.JsonValue | null | undefined,
  patch: {
    inboxIq?: PlanFeatures['inboxIq'];
    sparkmailer?: boolean;
    publicFeatureItems?: PlanFeatureItem[];
    publicFeatures?: string[];
  },
  plan: PlanFeatureSource
): PlanFeatures {
  const current = parsePlanFeatures(existing, plan);
  const inboxIq = patch.inboxIq ?? current.inboxIq;
  const sparkmailer = patch.sparkmailer ?? current.sparkmailer;
  const publicFeatureItems =
    patch.publicFeatureItems ??
    (patch.publicFeatures ? itemsFromPublicFeatureLabels(patch.publicFeatures) : current.publicFeatureItems);
  return {
    inboxIq,
    sparkmailer,
    publicFeatureItems,
    publicFeatures: enabledPublicFeatureLabels(publicFeatureItems),
  };
}

export function serializePlan(plan: Plan) {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    priceUsd: Number(plan.priceUsd),
    durationDays: plan.durationDays,
    maxEmailsPerDay: plan.maxEmailsPerDay,
    maxCampaignsPerDay: plan.maxCampaignsPerDay,
    features: parsePlanFeatures(plan.features, {
      maxEmailsPerDay: plan.maxEmailsPerDay,
      maxCampaignsPerDay: plan.maxCampaignsPerDay,
      durationDays: plan.durationDays,
      inboxIq: parsePlanFeatures(plan.features).inboxIq,
    }),
    isActive: plan.isActive,
    sortOrder: plan.sortOrder,
    highlighted: plan.highlighted,
    billingLabel: plan.billingLabel,
    description: plan.description,
  };
}

export async function seedDefaultPlans(): Promise<void> {
  for (const plan of DEFAULT_PLANS) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      create: {
        code: plan.code,
        name: plan.name,
        priceUsd: plan.priceUsd,
        durationDays: plan.durationDays,
        maxEmailsPerDay: plan.maxEmailsPerDay,
        maxCampaignsPerDay: plan.maxCampaignsPerDay,
        features: {
          inboxIq: plan.features.inboxIq,
          sparkmailer: plan.features.sparkmailer,
          publicFeatureItems: defaultPublicFeatureItems({
            maxEmailsPerDay: plan.maxEmailsPerDay,
            maxCampaignsPerDay: plan.maxCampaignsPerDay,
            durationDays: plan.durationDays,
            inboxIq: plan.features.inboxIq,
            sparkmailer: plan.features.sparkmailer,
          }),
        },
        isActive: plan.isActive,
        sortOrder: plan.sortOrder,
        highlighted: plan.highlighted,
        billingLabel: plan.billingLabel,
        description: plan.description,
      },
      update: {},
    });
  }
}

export async function backfillLicensePlans(): Promise<void> {
  const plans = await prisma.plan.findMany();
  const byCode = new Map(plans.map((p) => [p.code, p]));
  const popular = byCode.get('POPULAR');
  const pro = byCode.get('PRO');
  const enterprise = byCode.get('ENTERPRISE');
  if (!popular || !pro || !enterprise) return;

  const licenses = await prisma.license.findMany({
    where: { planId: null },
    select: { id: true, maxEmailsPerDay: true },
  });

  for (const license of licenses) {
    const plan =
      license.maxEmailsPerDay <= 2000 ? popular : license.maxEmailsPerDay <= 5000 ? pro : enterprise;
    await prisma.license.update({
      where: { id: license.id },
      data: { planId: plan.id },
    });
    await prisma.user.updateMany({
      where: { licenseId: license.id, planId: null },
      data: { planId: plan.id },
    });
  }
}

export async function getPlanByCode(code: string) {
  return prisma.plan.findUnique({ where: { code: code.trim().toUpperCase() } });
}

export async function listActivePlans() {
  const plans = await prisma.plan.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: 'asc' },
  });
  return plans.map(serializePlan);
}

export function normalizeInboxIq(value: string | null | undefined): PlanFeatures['inboxIq'] | null {
  if (value === 'none' || value === 'standard' || value === 'full') return value;
  return null;
}

export async function entitlementsForUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      planId: true,
      licenseId: true,
      inboxIqOverride: true,
      customMaxEmailsPerDay: true,
      customMaxCampaignsPerDay: true,
      plan: true,
      license: {
        select: {
          planId: true,
          plan: true,
          status: true,
          expiresAt: true,
          maxEmailsPerDay: true,
          maxCampaignsPerDay: true,
        },
      },
    },
  });
  const plan = user?.plan ?? user?.license?.plan ?? null;
  const planFeatures = plan
    ? parsePlanFeatures(plan.features, {
        maxEmailsPerDay: plan.maxEmailsPerDay,
        maxCampaignsPerDay: plan.maxCampaignsPerDay,
        durationDays: plan.durationDays,
        inboxIq: 'standard',
      })
    : { inboxIq: 'none' as const, sparkmailer: false, publicFeatures: [] as string[], publicFeatureItems: [] };
  const override = normalizeInboxIq(user?.inboxIqOverride);
  return {
    plan: plan ? serializePlan(plan) : null,
    features: {
      ...planFeatures,
      inboxIq: override ?? planFeatures.inboxIq,
    },
    inboxIqOverride: override,
    limits: {
      maxEmailsPerDay: user?.customMaxEmailsPerDay ?? user?.license?.maxEmailsPerDay ?? plan?.maxEmailsPerDay ?? 0,
      maxCampaignsPerDay:
        user?.customMaxCampaignsPerDay ?? user?.license?.maxCampaignsPerDay ?? plan?.maxCampaignsPerDay ?? 0,
      customMaxEmailsPerDay: user?.customMaxEmailsPerDay ?? null,
      customMaxCampaignsPerDay: user?.customMaxCampaignsPerDay ?? null,
    },
  };
}

export async function applyPlanLimitsToSubscribers(planId: string): Promise<void> {
  const plan = await prisma.plan.findUnique({ where: { id: planId } });
  if (!plan) return;

  const users = await prisma.user.findMany({
    where: { role: 'USER', OR: [{ planId }, { license: { planId } }] },
    select: {
      id: true,
      licenseId: true,
      customMaxEmailsPerDay: true,
      customMaxCampaignsPerDay: true,
    },
  });

  for (const user of users) {
    if (!user.licenseId) continue;
    await prisma.license.update({
      where: { id: user.licenseId },
      data: {
        planId,
        maxEmailsPerDay: user.customMaxEmailsPerDay ?? plan.maxEmailsPerDay,
        maxCampaignsPerDay: user.customMaxCampaignsPerDay ?? plan.maxCampaignsPerDay,
      },
    });
  }

  await prisma.license.updateMany({
    where: { planId, users: { none: {} } },
    data: {
      maxEmailsPerDay: plan.maxEmailsPerDay,
      maxCampaignsPerDay: plan.maxCampaignsPerDay,
    },
  });
}
