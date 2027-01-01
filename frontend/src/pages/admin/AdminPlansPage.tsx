import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../../services/api';

type Plan = {
  id: string;
  code: string;
  name: string;
  priceUsd: number;
  durationDays: number;
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  features: { inboxIq: 'none' | 'standard' | 'full'; sparkmailer: boolean };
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
};

export default function AdminPlansPage() {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Plan | null>(null);
  const [form, setForm] = useState(emptyForm);

  const { data: plans = [], isLoading } = useQuery<Plan[]>(['admin-plans'], () =>
    api.get('/admin/plans').then((r) => r.data)
  );

  const savePlan = useMutation(
    () => {
      const payload = {
        ...form,
        description: form.description.trim() || null,
      };
      return editing ? api.patch(`/admin/plans/${editing.id}`, payload) : api.post('/admin/plans', payload);
    },
    {
      onSuccess: () => {
        setError('');
        setEditing(null);
        setForm(emptyForm);
        void queryClient.invalidateQueries(['admin-plans']);
      },
      onError: (err) => setError(apiErrorMessage(err, 'Could not save plan')),
    }
  );

  const deletePlan = useMutation((id: string) => api.delete(`/admin/plans/${id}`), {
    onSuccess: () => {
      setError('');
      void queryClient.invalidateQueries(['admin-plans']);
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not delete plan')),
  });

  const startEdit = (plan: Plan) => {
    setEditing(plan);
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
    });
  };

  return (
    <div className="p-4 sm:p-8">
      <div className="max-w-6xl mx-auto space-y-8">
        <div>
          <h1 className="tactical-heading text-2xl">Subscription plans</h1>
          <p className="text-neutral-500 mt-1 font-medium">
            Create and edit plans, pricing, InboxIQ access, and sending limits. Limit changes apply immediately to users on that plan unless they have a custom override.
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
          <div className="flex gap-2">
            <button type="button" className="tactical-btn-primary rounded text-sm" onClick={() => savePlan.mutate()} disabled={savePlan.isLoading}>
              {editing ? 'Save plan' : 'Create plan'}
            </button>
            {editing && (
              <button type="button" className="tactical-btn-ghost rounded text-sm" onClick={() => { setEditing(null); setForm(emptyForm); }}>
                Cancel
              </button>
            )}
          </div>
        </section>

        <section className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
          {isLoading ? <p className="text-neutral-500">Loading plans…</p> : plans.map((plan) => (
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
              <div className="flex gap-3 pt-2">
                <button type="button" className="text-sm text-primary-400" onClick={() => startEdit(plan)}>Edit</button>
                <button type="button" className="text-sm text-red-400" onClick={() => deletePlan.mutate(plan.id)}>
                  {plan.isActive ? 'Deactivate or delete' : 'Delete'}
                </button>
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
