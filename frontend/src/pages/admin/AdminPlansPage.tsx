import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../../services/api';
import {
  defaultPublicFeatureItems,
  mergeCatalogItems,
  refreshSuggestedLabels,
  resolvePublicFeatures,
  type PlanFeatureItem,
} from '../../lib/planFeatures';

type Plan = {
  id: string;
  code: string;
  name: string;
  priceUsd: number;
  durationDays: number;
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  features: {
    inboxIq: 'none' | 'standard' | 'full';
    sparkmailer: boolean;
    publicFeatures?: string[];
    publicFeatureItems?: PlanFeatureItem[];
  };
  isActive: boolean;
  highlighted: boolean;
  billingLabel: string;
  description: string | null;
  sortOrder: number;
};

const emptyForm = {
  code: '',
  name: '',
  priceUsd: 100,
  durationDays: 365,
  maxEmailsPerDay: 2000,
  maxCampaignsPerDay: 10,
  inboxIq: 'standard' as Plan['features']['inboxIq'],
  isActive: true,
  highlighted: false,
  billingLabel: 'one-time',
  description: '',
  publicFeatureItems: defaultPublicFeatureItems({
    maxEmailsPerDay: 2000,
    maxCampaignsPerDay: 10,
    durationDays: 365,
    inboxIq: 'standard',
  }),
};

function planSource(form: typeof emptyForm) {
  return {
    maxEmailsPerDay: form.maxEmailsPerDay,
    maxCampaignsPerDay: form.maxCampaignsPerDay,
    durationDays: form.durationDays,
    inboxIq: form.inboxIq,
  };
}

export default function AdminPlansPage() {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Plan | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [customLabel, setCustomLabel] = useState('');

  const { data: plans = [], isLoading } = useQuery<Plan[]>(['admin-plans'], () =>
    api.get('/admin/plans').then((r) => r.data)
  );

  const savePlan = useMutation(
    () => {
      const payload = {
        code: form.code,
        name: form.name,
        priceUsd: form.priceUsd,
        durationDays: form.durationDays,
        maxEmailsPerDay: form.maxEmailsPerDay,
        maxCampaignsPerDay: form.maxCampaignsPerDay,
        inboxIq: form.inboxIq,
        isActive: form.isActive,
        highlighted: form.highlighted,
        billingLabel: form.billingLabel,
        description: form.description.trim() || null,
        publicFeatureItems: form.publicFeatureItems
          .map((item) => ({ ...item, label: item.label.trim() }))
          .filter((item) => item.label),
      };
      return editing ? api.patch(`/admin/plans/${editing.id}`, payload) : api.post('/admin/plans', payload);
    },
    {
      onSuccess: () => {
        setError('');
        setEditing(null);
        setForm(emptyForm);
        setCustomLabel('');
        void queryClient.invalidateQueries(['admin-plans']);
        void queryClient.invalidateQueries(['public-plans']);
      },
      onError: (err) => setError(apiErrorMessage(err, 'Could not save plan')),
    }
  );

  const deletePlan = useMutation((id: string) => api.delete(`/admin/plans/${id}`), {
    onSuccess: () => {
      setError('');
      void queryClient.invalidateQueries(['admin-plans']);
      void queryClient.invalidateQueries(['public-plans']);
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not delete plan')),
  });

  const startEdit = (plan: Plan) => {
    setEditing(plan);
    setCustomLabel('');
    setForm({
      code: plan.code,
      name: plan.name,
      priceUsd: plan.priceUsd,
      durationDays: plan.durationDays,
      maxEmailsPerDay: plan.maxEmailsPerDay,
      maxCampaignsPerDay: plan.maxCampaignsPerDay,
      inboxIq: plan.features.inboxIq,
      isActive: plan.isActive,
      highlighted: plan.highlighted,
      billingLabel: plan.billingLabel,
      description: plan.description ?? '',
      publicFeatureItems: mergeCatalogItems(plan.features.publicFeatureItems, {
        maxEmailsPerDay: plan.maxEmailsPerDay,
        maxCampaignsPerDay: plan.maxCampaignsPerDay,
        durationDays: plan.durationDays,
        inboxIq: plan.features.inboxIq,
      }),
    });
  };

  const updateItem = (key: string, patch: Partial<PlanFeatureItem>) => {
    setForm({
      ...form,
      publicFeatureItems: form.publicFeatureItems.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    });
  };

  const moveItem = (index: number, direction: -1 | 1) => {
    const next = [...form.publicFeatureItems];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setForm({ ...form, publicFeatureItems: next });
  };

  const addCustomFeature = () => {
    const label = customLabel.trim();
    if (!label) return;
    const key = `custom_${Date.now().toString(36)}`;
    setForm({
      ...form,
      publicFeatureItems: [...form.publicFeatureItems, { key, label, enabled: true }],
    });
    setCustomLabel('');
  };

  const previewFeatures = form.publicFeatureItems.filter((item) => item.enabled && item.label.trim()).map((item) => item.label.trim());

  return (
    <div className="p-4 sm:p-8">
      <div className="max-w-6xl mx-auto space-y-8">
        <div>
          <h1 className="tactical-heading text-2xl">Subscription plans</h1>
          <p className="text-neutral-500 mt-1 font-medium">
            Create and edit plans, pricing, InboxIQ access, sending limits, and the feature list shown on the public pricing page.
          </p>
        </div>
        {error && <p className="text-sm text-red-400">{error}</p>}

        <section className="tactical-card rounded-2xl p-6 border-t-2 border-t-primary-500/40 space-y-4">
          <h2 className="font-heading text-lg font-semibold">{editing ? `Edit ${editing.name}` : 'Create plan'}</h2>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Code</span><input className="tactical-input" placeholder="Code" value={form.code} disabled={Boolean(editing)} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Name</span><input className="tactical-input" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Price USD</span><input className="tactical-input" type="number" placeholder="Price USD" value={form.priceUsd} onChange={(e) => setForm({ ...form, priceUsd: Number(e.target.value) })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Duration days</span><input className="tactical-input" type="number" placeholder="Duration days" value={form.durationDays} onChange={(e) => setForm({ ...form, durationDays: Number(e.target.value) })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Max emails/day</span><input className="tactical-input" type="number" placeholder="Max emails/day" value={form.maxEmailsPerDay} onChange={(e) => setForm({ ...form, maxEmailsPerDay: Number(e.target.value) })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Max campaigns/day</span><input className="tactical-input" type="number" placeholder="Max campaigns/day" value={form.maxCampaignsPerDay} onChange={(e) => setForm({ ...form, maxCampaignsPerDay: Number(e.target.value) })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">InboxIQ</span>
            <select className="tactical-input" value={form.inboxIq} onChange={(e) => setForm({ ...form, inboxIq: e.target.value as Plan['features']['inboxIq'] })}>
              <option value="none">InboxIQ disabled</option>
              <option value="standard">InboxIQ standard</option>
              <option value="full">InboxIQ full</option>
            </select></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Billing label</span><input className="tactical-input" placeholder="Billing label" value={form.billingLabel} onChange={(e) => setForm({ ...form, billingLabel: e.target.value })} /></label>
            <label className="space-y-1.5"><span className="tactical-label mb-1.5 normal-case text-neutral-400">Description</span><input className="tactical-input" placeholder="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          </div>
          <div className="flex flex-wrap gap-4 text-sm text-neutral-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Active on pricing page</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.highlighted} onChange={(e) => setForm({ ...form, highlighted: e.target.checked })} /> Highlighted</label>
          </div>

          <div className="rounded-2xl border border-white/[0.08] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-heading font-semibold text-neutral-100">Public page features</h3>
                <p className="text-sm text-neutral-500 mt-1">Select which features appear on this plan, edit the wording, and add custom lines. Only checked items show on the public pricing page.</p>
              </div>
              <button
                type="button"
                className="tactical-btn-ghost rounded text-sm"
                onClick={() => setForm({ ...form, publicFeatureItems: refreshSuggestedLabels(form.publicFeatureItems, planSource(form)) })}
              >
                Refresh labels from plan settings
              </button>
            </div>
            <div className="space-y-2">
              {form.publicFeatureItems.map((item, index) => (
                <div key={item.key} className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-xl border border-white/[0.06] px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={item.enabled}
                      onChange={(e) => updateItem(item.key, { enabled: e.target.checked })}
                      aria-label={`Show ${item.label} on the public page`}
                    />
                    <input
                      className="tactical-input"
                      value={item.label}
                      maxLength={120}
                      onChange={(e) => updateItem(item.key, { label: e.target.value })}
                    />
                  </div>
                  <div className="flex items-center gap-1 sm:shrink-0">
                    <button type="button" className="tactical-btn-ghost rounded px-2 py-1 text-xs" onClick={() => moveItem(index, -1)} disabled={index === 0}>Up</button>
                    <button type="button" className="tactical-btn-ghost rounded px-2 py-1 text-xs" onClick={() => moveItem(index, 1)} disabled={index === form.publicFeatureItems.length - 1}>Down</button>
                    {item.key.startsWith('custom_') && (
                      <button
                        type="button"
                        className="text-xs text-red-400 px-2"
                        onClick={() => setForm({ ...form, publicFeatureItems: form.publicFeatureItems.filter((entry) => entry.key !== item.key) })}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className="tactical-input"
                placeholder="Add a custom feature"
                value={customLabel}
                maxLength={120}
                onChange={(e) => setCustomLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomFeature();
                  }
                }}
              />
              <button type="button" className="tactical-btn-ghost rounded text-sm shrink-0" onClick={addCustomFeature}>Add feature</button>
            </div>
            <div className="rounded-xl bg-white/[0.03] p-4">
              <p className="text-xs uppercase tracking-wide text-neutral-500 mb-2">Public preview</p>
              {previewFeatures.length === 0 ? (
                <p className="text-sm text-neutral-500">No features selected. The public card will show an empty list until you enable at least one item.</p>
              ) : (
                <ul className="space-y-1.5">
                  {previewFeatures.map((item) => (
                    <li key={item} className="text-sm text-neutral-300">• {item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="flex gap-2">
            <button type="button" className="tactical-btn-primary rounded text-sm" onClick={() => savePlan.mutate()} disabled={savePlan.isLoading}>
              {editing ? 'Save plan' : 'Create plan'}
            </button>
            {editing && (
              <button type="button" className="tactical-btn-ghost rounded text-sm" onClick={() => { setEditing(null); setForm(emptyForm); setCustomLabel(''); }}>
                Cancel
              </button>
            )}
          </div>
        </section>

        <section className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
          {isLoading ? <p className="text-neutral-500">Loading plans…</p> : plans.map((plan) => {
            const features = resolvePublicFeatures(plan.features, {
              maxEmailsPerDay: plan.maxEmailsPerDay,
              maxCampaignsPerDay: plan.maxCampaignsPerDay,
              durationDays: plan.durationDays,
              inboxIq: plan.features.inboxIq,
            });
            return (
            <div key={plan.id} className="tactical-card rounded-2xl p-5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-neutral-100">{plan.name}</p>
                  <p className="text-xs text-neutral-500">{plan.code} · ${plan.priceUsd} · {plan.billingLabel}</p>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded ${plan.isActive ? 'bg-primary-500/20 text-primary-400' : 'bg-neutral-500/20 text-neutral-400'}`}>
                  {plan.isActive ? 'Active' : 'Inactive'}
                </span>
              </div>
              <p className="text-sm text-neutral-400">{plan.maxEmailsPerDay.toLocaleString()} emails/day · {plan.maxCampaignsPerDay} campaigns/day</p>
              <p className="text-sm text-neutral-400">InboxIQ: {plan.features.inboxIq} · {plan.durationDays} days</p>
              {plan.description && <p className="text-sm text-neutral-500">{plan.description}</p>}
              <ul className="space-y-1 pt-1">
                {features.map((item) => (
                  <li key={item} className="text-sm text-neutral-300">• {item}</li>
                ))}
              </ul>
              <div className="flex gap-3 pt-2">
                <button type="button" className="text-sm text-primary-400" onClick={() => startEdit(plan)}>Edit</button>
                <button type="button" className="text-sm text-red-400" onClick={() => deletePlan.mutate(plan.id)}>
                  {plan.isActive ? 'Deactivate or delete' : 'Delete'}
                </button>
              </div>
            </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}
