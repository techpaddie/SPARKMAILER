import { prisma } from '../utils/prisma';
import { licenseService } from './license.service';
import { normalizeInboxIq } from './plan.service';

export async function assignPlanToUser(
  userId: string,
  planId: string,
  options?: { resetCustomLimits?: boolean; extendExpiry?: boolean }
) {
  const [user, plan] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.plan.findUnique({ where: { id: planId } }),
  ]);
  if (!user || user.role !== 'USER') {
    throw Object.assign(new Error('User not found'), { status: 404 });
  }
  if (!plan) {
    throw Object.assign(new Error('Plan not found'), { status: 404 });
  }

  const resetCustom = options?.resetCustomLimits !== false;
  const customEmails = resetCustom ? null : user.customMaxEmailsPerDay;
  const customCampaigns = resetCustom ? null : user.customMaxCampaignsPerDay;
  const maxEmailsPerDay = customEmails ?? plan.maxEmailsPerDay;
  const maxCampaignsPerDay = customCampaigns ?? plan.maxCampaignsPerDay;

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + plan.durationDays);

  let licenseId = user.licenseId;
  if (licenseId) {
    await prisma.license.update({
      where: { id: licenseId },
      data: {
        planId: plan.id,
        maxEmailsPerDay,
        maxCampaignsPerDay,
        status: 'ACTIVE',
        ...(options?.extendExpiry === false ? {} : { expiresAt }),
      },
    });
  } else {
    const license = await licenseService.create({
      expiresAt,
      maxEmailsPerDay,
      maxCampaignsPerDay,
      assignedEmail: user.email,
      notes: `Admin assigned ${plan.code}`,
      planId: plan.id,
    });
    licenseId = license.id;
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      planId: plan.id,
      licenseId,
      ...(resetCustom ? { customMaxEmailsPerDay: null, customMaxCampaignsPerDay: null } : {}),
    },
  });

  const existingSub = await prisma.subscription.findFirst({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
  });
  if (existingSub) {
    await prisma.subscription.update({
      where: { id: existingSub.id },
      data: {
        planId: plan.id,
        licenseId,
        status: 'ACTIVE',
        startsAt: existingSub.startsAt ?? new Date(),
        endsAt: options?.extendExpiry === false ? existingSub.endsAt : expiresAt,
      },
    });
  } else {
    await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        licenseId,
        status: 'ACTIVE',
        startsAt: new Date(),
        endsAt: expiresAt,
      },
    });
  }

  return prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    include: {
      plan: true,
      license: true,
    },
  });
}

export async function updateUserAccess(
  userId: string,
  input: {
    inboxIqOverride?: string | null;
    customMaxEmailsPerDay?: number | null;
    customMaxCampaignsPerDay?: number | null;
    maxEmailsPerDay?: number;
    maxCampaignsPerDay?: number;
  }
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.role !== 'USER') {
    throw Object.assign(new Error('User not found'), { status: 404 });
  }

  const inboxIqOverride =
    input.inboxIqOverride === undefined ? undefined : input.inboxIqOverride === null ? null : normalizeInboxIq(input.inboxIqOverride);
  if (input.inboxIqOverride && inboxIqOverride == null) {
    throw Object.assign(new Error('InboxIQ override must be none, standard, full, or empty'), { status: 400 });
  }

  const customMaxEmailsPerDay =
    input.customMaxEmailsPerDay !== undefined ? input.customMaxEmailsPerDay : input.maxEmailsPerDay;
  const customMaxCampaignsPerDay =
    input.customMaxCampaignsPerDay !== undefined ? input.customMaxCampaignsPerDay : input.maxCampaignsPerDay;

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      ...(inboxIqOverride !== undefined ? { inboxIqOverride } : {}),
      ...(customMaxEmailsPerDay !== undefined ? { customMaxEmailsPerDay } : {}),
      ...(customMaxCampaignsPerDay !== undefined ? { customMaxCampaignsPerDay } : {}),
    },
  });

  if (customMaxEmailsPerDay !== undefined || customMaxCampaignsPerDay !== undefined || input.maxEmailsPerDay || input.maxCampaignsPerDay) {
    const license = user.licenseId
      ? await prisma.license.findUnique({ where: { id: user.licenseId } })
      : await prisma.license.findFirst({
          where: { assignedEmail: { equals: user.email, mode: 'insensitive' }, status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
        });
    const plan = user.planId
      ? await prisma.plan.findUnique({ where: { id: user.planId } })
      : license?.planId
        ? await prisma.plan.findUnique({ where: { id: license.planId } })
        : null;
    if (license) {
      if (!user.licenseId) {
        await prisma.user.update({ where: { id: user.id }, data: { licenseId: license.id, planId: user.planId ?? license.planId } });
      }
      await prisma.license.update({
        where: { id: license.id },
        data: {
          maxEmailsPerDay:
            customMaxEmailsPerDay ??
            (customMaxEmailsPerDay === null ? plan?.maxEmailsPerDay : undefined) ??
            input.maxEmailsPerDay ??
            license.maxEmailsPerDay,
          maxCampaignsPerDay:
            customMaxCampaignsPerDay ??
            (customMaxCampaignsPerDay === null ? plan?.maxCampaignsPerDay : undefined) ??
            input.maxCampaignsPerDay ??
            license.maxCampaignsPerDay,
        },
      });
    }
  }

  return updated;
}
