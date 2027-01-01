import { prisma } from '../utils/prisma';
import type { Plan, Prisma } from '@prisma/client';

export type PlanFeatures = {
  inboxIq: 'none' | 'standard' | 'full';
  sparkmailer: boolean;
};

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
    features: { inboxIq: 'standard', sparkmailer: true },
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
    features: { inboxIq: 'full', sparkmailer: true },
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
    features: { inboxIq: 'full', sparkmailer: true },
    isActive: true,
    sortOrder: 3,
    highlighted: false,
    billingLabel: '/ 12 months',
    description: 'Highest sending limits with full InboxIQ access.',
  },
];

export function parsePlanFeatures(raw: Prisma.JsonValue | null | undefined): PlanFeatures {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const inboxIq = value.inboxIq === 'full' || value.inboxIq === 'standard' || value.inboxIq === 'none' ? value.inboxIq : 'standard';
  return {
    inboxIq,
    sparkmailer: value.sparkmailer !== false,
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
    features: parsePlanFeatures(plan.features),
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
        features: plan.features,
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
  const planFeatures = plan ? parsePlanFeatures(plan.features) : { inboxIq: 'none' as const, sparkmailer: false };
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
