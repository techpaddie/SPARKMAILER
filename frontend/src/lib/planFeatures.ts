export type InboxIqLevel = 'none' | 'standard' | 'full';

export type PlanFeatureItem = {
  key: string;
  label: string;
  enabled: boolean;
};

export type PlanFeatureSource = {
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  durationDays: number;
  inboxIq: InboxIqLevel | string;
};

export const PLAN_FEATURE_CATALOG: Array<{ key: string; title: string }> = [
  { key: 'license', title: 'License key access' },
  { key: 'emails', title: 'Daily email limit' },
  { key: 'campaigns', title: 'Daily campaign limit' },
  { key: 'duration', title: 'Plan duration' },
  { key: 'inboxIq', title: 'InboxIQ access' },
  { key: 'sparkmailer', title: 'SparkMailer sending' },
  { key: 'smtp', title: 'SMTP rotation' },
  { key: 'tracking', title: 'Tracking' },
  { key: 'lists', title: 'Lists, leads, and templates' },
  { key: 'support', title: 'Ticket support' },
];

export function suggestedFeatureLabel(key: string, plan: PlanFeatureSource): string {
  const months = Math.max(1, Math.round(plan.durationDays / 30));
  switch (key) {
    case 'license':
      return 'License key access';
    case 'emails':
      return `0–${plan.maxEmailsPerDay.toLocaleString()} emails per day`;
    case 'campaigns':
      return `${plan.maxCampaignsPerDay} campaigns per day`;
    case 'duration':
      return `Valid for ${months} months`;
    case 'inboxIq':
      return plan.inboxIq === 'full' ? 'Full InboxIQ access' : plan.inboxIq === 'none' ? 'InboxIQ not included' : 'InboxIQ standard access';
    case 'sparkmailer':
      return 'SparkMailer campaign sending';
    case 'smtp':
      return 'SMTP rotation';
    case 'tracking':
      return 'Open, click, and bounce tracking';
    case 'lists':
      return 'Lists, leads, and templates';
    case 'support':
      return 'Ticket support';
    default:
      return '';
  }
}

export function defaultPublicFeatureItems(plan: PlanFeatureSource): PlanFeatureItem[] {
  return PLAN_FEATURE_CATALOG.map((item) => ({
    key: item.key,
    label: suggestedFeatureLabel(item.key, plan),
    enabled: item.key === 'license' || item.key === 'emails' || item.key === 'duration' || (item.key === 'inboxIq' && plan.inboxIq !== 'none'),
  }));
}

export function resolvePublicFeatures(
  features: { publicFeatures?: string[]; publicFeatureItems?: PlanFeatureItem[]; inboxIq?: string } | undefined,
  plan: PlanFeatureSource
): string[] {
  if (Array.isArray(features?.publicFeatures)) {
    return features.publicFeatures;
  }
  if (features?.publicFeatureItems) {
    return features.publicFeatureItems.filter((item) => item.enabled).map((item) => item.label);
  }
  return defaultPublicFeatureItems({ ...plan, inboxIq: features?.inboxIq ?? plan.inboxIq })
    .filter((item) => item.enabled)
    .map((item) => item.label);
}

export function mergeCatalogItems(items: PlanFeatureItem[] | undefined, plan: PlanFeatureSource): PlanFeatureItem[] {
  const current = items && items.length > 0 ? items : defaultPublicFeatureItems(plan);
  const byKey = new Map(current.map((item) => [item.key, item]));
  const catalog = PLAN_FEATURE_CATALOG.map((entry) => {
    const existing = byKey.get(entry.key);
    return existing ?? { key: entry.key, label: suggestedFeatureLabel(entry.key, plan), enabled: false };
  });
  const extras = current.filter((item) => !PLAN_FEATURE_CATALOG.some((entry) => entry.key === item.key));
  return [...catalog, ...extras];
}

export function refreshSuggestedLabels(items: PlanFeatureItem[], plan: PlanFeatureSource): PlanFeatureItem[] {
  return items.map((item) => {
    const suggested = suggestedFeatureLabel(item.key, plan);
    return suggested ? { ...item, label: suggested } : item;
  });
}
