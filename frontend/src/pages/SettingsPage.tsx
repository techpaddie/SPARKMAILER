import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../services/api';
import Icon from '../components/Icon';
import { ScrollableListRegion } from '../components/ScrollableListRegion';
import DeliverabilityChecklist from '../components/DeliverabilityChecklist';
import EspSmtpGuidance from '../components/EspSmtpGuidance';

type SmtpServerItem = {
  id: string;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  fromName: string | null;
  healthScore: number;
  isActive: boolean;
  /** When false, server is skipped for campaign sends and rotation (SMTP test still works). */
  bulkSendEnabled?: boolean;
  weight: number;
  sendDelayMs: number;
  maxSendsPerMinute: number;
  maxSendsPerCampaign?: number;
  campaignEmailsSent?: number;
};

function smtpIsEligible(server: { isActive: boolean; healthScore: number; bulkSendEnabled?: boolean }) {
  return server.isActive && server.bulkSendEnabled !== false && server.healthScore >= 30;
}

function smtpCanDeactivate(server: { isActive: boolean; healthScore: number }) {
  return server.isActive && server.healthScore >= 30;
}

function SmtpDeliveryControlsRow({
  server,
  statusBadge,
  onSave,
  onActivate,
  onDeactivate,
  isSaving,
  statusBusy,
  saveError,
}: {
  server: SmtpServerItem;
  statusBadge: ReturnType<typeof smtpStatusBadge>;
  onSave: (data: { weight: number; sendDelayMs: number; maxSendsPerMinute: number; maxSendsPerCampaign: number }) => void;
  onActivate: () => void;
  onDeactivate: () => void;
  isSaving: boolean;
  statusBusy: boolean;
  saveError: string | null;
}) {
  const [weight, setWeight] = useState(String(server.weight ?? 10));
  const [sendDelayMs, setSendDelayMs] = useState(String(server.sendDelayMs ?? 0));
  const [maxSendsPerMinute, setMaxSendsPerMinute] = useState(String(server.maxSendsPerMinute ?? 0));
  const [maxSendsPerCampaign, setMaxSendsPerCampaign] = useState(String(server.maxSendsPerCampaign ?? 0));
  const [localErr, setLocalErr] = useState('');

  useEffect(() => {
    setWeight(String(server.weight ?? 10));
    setSendDelayMs(String(server.sendDelayMs ?? 0));
    setMaxSendsPerMinute(String(server.maxSendsPerMinute ?? 0));
    setMaxSendsPerCampaign(String(server.maxSendsPerCampaign ?? 0));
    setLocalErr('');
  }, [server.id, server.weight, server.sendDelayMs, server.maxSendsPerMinute, server.maxSendsPerCampaign]);

  const dirty =
    weight !== String(server.weight ?? 10) ||
    sendDelayMs !== String(server.sendDelayMs ?? 0) ||
    maxSendsPerMinute !== String(server.maxSendsPerMinute ?? 0) ||
    maxSendsPerCampaign !== String(server.maxSendsPerCampaign ?? 0);

  const trySave = () => {
    setLocalErr('');
    const w = parseInt(weight, 10);
    const d = parseInt(sendDelayMs, 10);
    const m = parseInt(maxSendsPerMinute, 10);
    if (Number.isNaN(w) || w < 1 || w > 1000) {
      setLocalErr('Weight: 1–1000');
      return;
    }
    if (Number.isNaN(d) || d < 0 || d > 120_000) {
      setLocalErr('Delay: 0–120000 ms');
      return;
    }
    const cap = parseInt(maxSendsPerCampaign, 10);
    if (Number.isNaN(m) || m < 0 || m > 10_000) {
      setLocalErr('Max/min: 0–10000 (0 = unlimited)');
      return;
    }
    if (Number.isNaN(cap) || cap < 0 || cap > 1_000_000) {
      setLocalErr('Campaign limit: 0–1000000 (0 = unlimited)');
      return;
    }
    onSave({ weight: w, sendDelayMs: d, maxSendsPerMinute: m, maxSendsPerCampaign: cap });
  };

  const err = localErr || saveError;

  return (
    <tr className="border-b border-white/[0.06] hover:bg-white/[0.02]">
      <td className="py-3 px-3 align-top min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex w-2 h-2 rounded-full shrink-0 ${smtpIsEligible(server) ? 'bg-emerald-400' : 'bg-red-400'}`} />
          <span className="font-medium text-neutral-100 truncate">{server.name}</span>
          <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${statusBadge.className}`}>{statusBadge.label}</span>
        </div>
        <p className="text-xs text-neutral-500 mt-1 font-mono truncate">{server.fromEmail}</p>
        {server.bulkSendEnabled === false ? (
          <p className="text-xs text-slate-400 mt-1">Excluded from campaign rotation (pacing still editable).</p>
        ) : null}
      </td>
      <td className="py-3 px-2 align-top whitespace-nowrap text-sm text-neutral-400">{Math.round(server.healthScore)}%</td>
      <td className="py-3 px-2 align-top whitespace-nowrap text-sm text-neutral-100 tabular-nums" title="Accepted campaign emails sent through this server">
        {(server.campaignEmailsSent ?? 0).toLocaleString()}
      </td>
      <td className="py-3 px-2 align-top">
        <input
          type="number"
          min={1}
          max={1000}
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          className="tactical-input py-1.5 text-sm w-full min-w-[4rem] max-w-[6rem]"
          title="Relative share in rotation when healthy"
        />
      </td>
      <td className="py-3 px-2 align-top">
        <input
          type="number"
          min={0}
          max={120000}
          value={sendDelayMs}
          onChange={(e) => setSendDelayMs(e.target.value)}
          className="tactical-input py-1.5 text-sm w-full min-w-[4rem] max-w-[7rem]"
          title="Extra milliseconds to wait after each successful send via this SMTP"
        />
      </td>
      <td className="py-3 px-2 align-top">
        <input
          type="number"
          min={0}
          max={10000}
          value={maxSendsPerMinute}
          onChange={(e) => setMaxSendsPerMinute(e.target.value)}
          className="tactical-input py-1.5 text-sm w-full min-w-[4rem] max-w-[7rem]"
          title="0 = no limit"
        />
      </td>
      <td className="py-3 px-2 align-top">
        <input
          type="number"
          min={0}
          max={1000000}
          value={maxSendsPerCampaign}
          onChange={(e) => setMaxSendsPerCampaign(e.target.value)}
          className="tactical-input py-1.5 text-sm w-full min-w-[4rem] max-w-[7rem]"
          title="Accepted emails per campaign on this server. 0 = no limit. At the cap this server is turned off and the campaign rotates or asks you to pick another."
        />
      </td>
      <td className="py-3 px-2 align-top">
        <div className="flex flex-col items-start gap-1.5">
          {smtpCanDeactivate(server) ? (
            <button
              type="button"
              disabled={statusBusy}
              onClick={onDeactivate}
              className="px-3 py-1.5 rounded text-xs bg-red-600 hover:bg-red-500 text-white disabled:opacity-40 whitespace-nowrap"
            >
              {statusBusy ? 'Updating…' : 'Deactivate'}
            </button>
          ) : (
            <button
              type="button"
              disabled={statusBusy}
              onClick={onActivate}
              className="tactical-btn-primary rounded text-xs px-3 py-1.5 disabled:opacity-40 whitespace-nowrap"
            >
              {statusBusy ? 'Updating…' : 'Activate'}
            </button>
          )}
          <button
            type="button"
            disabled={!dirty || isSaving}
            onClick={trySave}
            className="tactical-btn-primary rounded text-xs px-3 py-1.5 disabled:opacity-40 whitespace-nowrap"
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
          {err ? <p className="text-xs text-red-400 mt-1.5 max-w-[10rem] leading-snug">{err}</p> : null}
        </div>
      </td>
    </tr>
  );
}

function smtpStatusBadge(server: SmtpServerItem) {
  if (smtpIsEligible(server)) {
    return {
      label: 'Active',
      className: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/20',
    };
  }
  return {
    label: 'Inactive',
    className: 'bg-red-500/15 text-red-300 border border-red-500/20',
  };
}

function SmtpLimitModeCard() {
  const queryClient = useQueryClient();
  const { data: me } = useQuery(['me'], () => api.get('/auth/me').then((r) => r.data), { retry: 1 });
  const mode = me?.smtpLimitMode === 'rotate' ? 'rotate' : 'pause';
  const save = useMutation(
    (next: 'pause' | 'rotate') => api.patch<{ smtpLimitMode: string }>('/smtp-servers/limit-mode', { mode: next }),
    {
      onSuccess: (response) => {
        queryClient.setQueryData(['me'], (current: { smtpLimitMode?: string } | undefined) =>
          current ? { ...current, smtpLimitMode: response.data.smtpLimitMode } : current
        );
      },
    }
  );

  return (
    <div className="rounded-xl bg-surface-700/40 border border-white/[0.06] p-5">
      <h3 className="font-semibold text-neutral-100 mb-1">When an SMTP send limit is reached</h3>
      <p className="text-sm text-neutral-500 mb-4">
        A server that hits its cap or fails is turned off immediately. This choice decides whether the campaign asks you to pick the next active server or switches on its own.
      </p>
      <div className="space-y-3">
        <label className="flex items-start gap-3 text-sm text-neutral-200">
          <input
            type="radio"
            name="smtp-limit-mode"
            className="mt-1 accent-primary-400"
            checked={mode === 'pause'}
            disabled={save.isLoading}
            onChange={() => save.mutate('pause')}
          />
          <span>
            <span className="font-medium text-neutral-100">Pause and ask</span>
            <span className="block text-neutral-500">Sending stops so you can activate or pick another SMTP server, or abort the campaign.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm text-neutral-200">
          <input
            type="radio"
            name="smtp-limit-mode"
            className="mt-1 accent-primary-400"
            checked={mode === 'rotate'}
            disabled={save.isLoading}
            onChange={() => save.mutate('rotate')}
          />
          <span>
            <span className="font-medium text-neutral-100">Automatic rotation</span>
            <span className="block text-neutral-500">The next active SMTP server sends the remaining mail. If none are left, the campaign pauses for you to choose.</span>
          </span>
        </label>
      </div>
      {save.isError ? (
        <p className="mt-3 text-sm text-red-400">{apiErrorMessage(save.error, 'Could not save this choice')}</p>
      ) : null}
    </div>
  );
}

type SettingsTab = 'account' | 'smtp' | 'delivery' | 'deliverability' | 'integrations';

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: 'account', label: 'Account', icon: 'person' },
  { id: 'smtp', label: 'SMTP Configuration', icon: 'dns' },
  { id: 'delivery', label: 'Email Delivery Settings', icon: 'send' },
  { id: 'deliverability', label: 'Deliverability', icon: 'shield' },
  { id: 'integrations', label: 'Integrations & Limits', icon: 'api' },
];

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const [smtpForm, setSmtpForm] = useState<{
    name: string;
    host: string;
    port: string;
    secure: boolean;
    username: string;
    password: string;
    fromEmail: string;
    fromName: string;
    weight: string;
    sendDelayMs: string;
    maxSendsPerMinute: string;
    maxSendsPerCampaign: string;
  }>({
    name: '',
    host: '',
    port: '587',
    secure: false,
    username: '',
    password: '',
    fromEmail: '',
    fromName: '',
    weight: '10',
    sendDelayMs: '0',
    maxSendsPerMinute: '0',
    maxSendsPerCampaign: '0',
  });
  const [editingSmtpId, setEditingSmtpId] = useState<string | null>(null);
  const [smtpError, setSmtpError] = useState('');
  const [activeTab, setActiveTab] = useState<SettingsTab>('account');

  const { data: me, isLoading: meLoading, error: meError } = useQuery(
    ['me'],
    () => api.get('/auth/me').then((r) => r.data),
    { retry: 1, refetchInterval: 30_000, refetchOnWindowFocus: true }
  );
  const { data: smtpServers = [], isLoading: smtpLoading, error: smtpLoadError } = useQuery(
    ['smtp-servers'],
    () => api.get('/smtp-servers').then((r) => r.data),
    { retry: 1 }
  );

  const createSmtp = useMutation(
    (data: Record<string, unknown>) => api.post('/smtp-servers', data),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries(['deliverability-summary']);
        setSmtpForm({ name: '', host: '', port: '587', secure: false, username: '', password: '', fromEmail: '', fromName: '', weight: '10', sendDelayMs: '0', maxSendsPerMinute: '0', maxSendsPerCampaign: '0' });
        setSmtpError('');
      },
      onError: (err: unknown) => {
        setSmtpError(apiErrorMessage(err, 'Failed to add SMTP server'));
      },
    }
  );
  const updateSmtp = useMutation(
    ({ id, data }: { id: string; data: Record<string, unknown> }) => api.patch(`/smtp-servers/${id}`, data),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries(['deliverability-summary']);
        setEditingSmtpId(null);
        setSmtpForm({ name: '', host: '', port: '587', secure: false, username: '', password: '', fromEmail: '', fromName: '', weight: '10', sendDelayMs: '0', maxSendsPerMinute: '0', maxSendsPerCampaign: '0' });
        setSmtpError('');
      },
      onError: (err: unknown) => {
        setSmtpError(apiErrorMessage(err, 'Failed to update SMTP server'));
      },
    }
  );
  const deleteSmtp = useMutation(
    (id: string) => api.delete(`/smtp-servers/${id}`),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries(['deliverability-summary']);
      },
    }
  );

  const patchSmtpQuick = useMutation(
    ({ id, data }: { id: string; data: Record<string, unknown> }) => api.patch(`/smtp-servers/${id}`, data),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
      },
    }
  );

  const [deliverySaveError, setDeliverySaveError] = useState<{ id: string; message: string } | null>(null);

  const patchDeliverySettings = useMutation(
    ({ id, data }: { id: string; data: { weight: number; sendDelayMs: number; maxSendsPerMinute: number; maxSendsPerCampaign: number } }) =>
      api.patch(`/smtp-servers/${id}`, data),
    {
      onMutate: ({ id }) => {
        setDeliverySaveError((prev) => (prev?.id === id ? null : prev));
      },
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        setDeliverySaveError(null);
      },
      onError: (err: unknown, variables) => {
        setDeliverySaveError({ id: variables.id, message: apiErrorMessage(err, 'Failed to save delivery settings') });
      },
    }
  );
  const deactivateSmtp = useMutation(
    (id: string) => api.post(`/smtp-servers/${id}/deactivate`),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries(['deliverability-summary']);
        setSmtpError('');
      },
      onError: (err: unknown) => {
        setSmtpError(apiErrorMessage(err, 'Failed to deactivate SMTP server'));
      },
    }
  );
  const reactivateSmtp = useMutation(
    (id: string) => api.post(`/smtp-servers/${id}/reactivate`),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['smtp-servers']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries(['deliverability-summary']);
        setSmtpError('');
      },
      onError: (err: unknown) => {
        setSmtpError(apiErrorMessage(err, 'Failed to reactivate SMTP server'));
      },
    }
  );

  const handleSmtpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSmtpError('');
    const port = parseInt(smtpForm.port, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setSmtpError('Port must be a whole number from 1 to 65535.');
      return;
    }
    const fromEmail = smtpForm.fromEmail.trim();
    if (!fromEmail.includes('@')) {
      setSmtpError('From email must be a valid email address.');
      return;
    }
    if (editingSmtpId) {
      const payload: Record<string, unknown> = {
        name: smtpForm.name,
        host: smtpForm.host,
        port,
        secure: smtpForm.secure,
        username: smtpForm.username,
        fromEmail,
        fromName: smtpForm.fromName || undefined,
        weight: Math.min(1000, Math.max(1, parseInt(smtpForm.weight, 10) || 10)),
        sendDelayMs: Math.min(120_000, Math.max(0, parseInt(smtpForm.sendDelayMs, 10) || 0)),
        maxSendsPerMinute: Math.min(10_000, Math.max(0, parseInt(smtpForm.maxSendsPerMinute, 10) || 0)),
        maxSendsPerCampaign: Math.min(1_000_000, Math.max(0, parseInt(smtpForm.maxSendsPerCampaign, 10) || 0)),
      };
      if (smtpForm.password) payload.password = smtpForm.password;
      updateSmtp.mutate({ id: editingSmtpId, data: payload });
    } else {
      createSmtp.mutate({
        name: smtpForm.name,
        host: smtpForm.host,
        port,
        secure: smtpForm.secure,
        username: smtpForm.username,
        password: smtpForm.password,
        fromEmail,
        fromName: smtpForm.fromName || undefined,
        weight: Math.min(1000, Math.max(1, parseInt(smtpForm.weight, 10) || 10)),
        sendDelayMs: Math.min(120_000, Math.max(0, parseInt(smtpForm.sendDelayMs, 10) || 0)),
        maxSendsPerMinute: Math.min(10_000, Math.max(0, parseInt(smtpForm.maxSendsPerMinute, 10) || 0)),
        maxSendsPerCampaign: Math.min(1_000_000, Math.max(0, parseInt(smtpForm.maxSendsPerCampaign, 10) || 0)),
      });
    }
  };

  return (
    <div className="p-8">
      <div className="max-w-6xl mx-auto">
        <h1 className="tactical-heading text-2xl">Settings</h1>
        <p className="tactical-label mb-6 normal-case text-neutral-500">
          Manage account, SMTP, delivery, deliverability, and integrations.
        </p>

        {/* Tab bar */}
        <div className="flex flex-wrap gap-1 border-b border-white/[0.08] mb-8">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'border-primary-500 text-primary-400 bg-white/[0.03]'
                  : 'border-transparent text-neutral-500 hover:text-neutral-300 hover:bg-white/[0.02]'
              }`}
            >
              <Icon name={tab.icon} size={18} />
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'account' && (
        <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 p-6">
          <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-4 flex items-center gap-2 tracking-tight">
            <Icon name="person" size={20} className="text-primary-500/80" /> Account
          </h2>
          {meLoading && (
            <p className="text-neutral-500 text-sm">Loading account…</p>
          )}
          {Boolean(meError) && !meLoading && (
            <p className="text-amber-400 text-sm">Unable to load account. You may need to sign in again.</p>
          )}
          {!meLoading && !meError && (
            <div className="grid sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-neutral-500">Email</p>
                <p className="text-neutral-100 mt-0.5">{me?.email ?? '—'}</p>
              </div>
              <div>
                <p className="text-neutral-500">Name</p>
                <p className="text-neutral-100 mt-0.5">{me?.name ?? '—'}</p>
              </div>
              {me?.lastLoginAt && (
                <div>
                  <p className="text-neutral-500">Last login</p>
                  <p className="text-neutral-100 mt-0.5">
                    {new Date(me.lastLoginAt).toLocaleString()}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
        )}

        {activeTab === 'smtp' && (
        <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 p-6">
          <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-4 flex items-center gap-2 tracking-tight">
            <Icon name="dns" size={20} className="text-primary-500/80" /> SMTP configuration
          </h2>
          <p className="text-neutral-500 text-sm mb-4">
            Add SMTP servers to send campaign emails. Passwords are stored encrypted. Use <strong className="text-neutral-400 font-medium">Use in campaigns</strong> to exclude a server from rotation while keeping it available for SMTP tests.
          </p>
          {smtpLoading && <p className="text-neutral-500 text-sm">Loading...</p>}
          {Boolean(smtpLoadError) && !smtpLoading && (
            <p className="text-amber-400 text-sm mb-4">{apiErrorMessage(smtpLoadError, 'Unable to load SMTP servers.')}</p>
          )}
          {!smtpLoading && !smtpLoadError && smtpServers.length > 0 && (
            <ScrollableListRegion ariaLabel="Configured SMTP servers" className="mb-6 pr-1 -mr-1">
              <ul className="space-y-3">
                {smtpServers.map((s: SmtpServerItem) => {
                  const status = smtpStatusBadge(s);
                  return (
                  <li
                    key={s.id}
                    className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 py-4 px-4 bg-surface-700/50 rounded-lg border border-white/10"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <p className="font-medium text-neutral-100">{s.name}</p>
                        <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${status.className}`}>
                          {status.label}
                        </span>
                      </div>
                      <p className="text-sm text-neutral-400 break-words">
                        {s.host}:{s.port} {s.secure ? '• SSL/TLS' : '• STARTTLS/Plain'} • From: {s.fromEmail}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-neutral-500 font-sans">
                        <span>Health: {Math.round(s.healthScore)}%</span>
                        <span>User: {s.username}</span>
                      </div>
                      <label className="mt-3 flex items-center gap-2 cursor-pointer text-sm text-neutral-300 font-sans select-none">
                        <input
                          type="checkbox"
                          className="rounded border-white/20 bg-surface-700 text-primary-500 focus:ring-primary-500/40"
                          checked={s.bulkSendEnabled !== false}
                          onChange={(e) => patchSmtpQuick.mutate({ id: s.id, data: { bulkSendEnabled: e.target.checked } })}
                          disabled={patchSmtpQuick.isLoading && patchSmtpQuick.variables?.id === s.id}
                        />
                        Use in campaigns
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {smtpCanDeactivate(s) ? (
                        <button
                          type="button"
                          onClick={() => deactivateSmtp.mutate(s.id)}
                          disabled={deactivateSmtp.isLoading && deactivateSmtp.variables === s.id}
                          className="px-4 py-2 rounded text-sm bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
                        >
                          {deactivateSmtp.isLoading && deactivateSmtp.variables === s.id ? 'Deactivating…' : 'Deactivate'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => reactivateSmtp.mutate(s.id)}
                          disabled={reactivateSmtp.isLoading && reactivateSmtp.variables === s.id}
                          className="tactical-btn-primary rounded text-sm disabled:opacity-50"
                        >
                          {reactivateSmtp.isLoading && reactivateSmtp.variables === s.id ? 'Activating…' : 'Activate'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSmtpId(s.id);
                          setSmtpForm({
                            name: s.name,
                            host: s.host,
                            port: String(s.port),
                            secure: s.secure,
                            username: s.username,
                            password: '',
                            fromEmail: s.fromEmail,
                            fromName: s.fromName ?? '',
                            weight: String((s as SmtpServerItem).weight ?? 10),
                            sendDelayMs: String((s as SmtpServerItem).sendDelayMs ?? 0),
                            maxSendsPerMinute: String((s as SmtpServerItem).maxSendsPerMinute ?? 0),
                            maxSendsPerCampaign: String((s as SmtpServerItem).maxSendsPerCampaign ?? 0),
                          });
                        }}
                        className="tactical-btn-ghost rounded text-sm"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSmtp.mutate(s.id)}
                        className="text-red-400 hover:text-red-300 text-sm px-2 py-1"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                )})}
              </ul>
            </ScrollableListRegion>
          )}
          <form onSubmit={handleSmtpSubmit} className="space-y-5">
            <h3 className="font-heading font-semibold text-sm text-neutral-200 tracking-tight">
              {editingSmtpId ? 'Update SMTP server' : 'Add SMTP server'}
            </h3>
            <div className="grid sm:grid-cols-2 gap-x-4 gap-y-5">
              <div className="space-y-1.5">
                <label className="tactical-label normal-case text-neutral-400">Name</label>
                <input
                  type="text"
                  value={smtpForm.name}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, name: e.target.value }))}
                  className="tactical-input"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label className="tactical-label normal-case text-neutral-400">Host</label>
                <input
                  type="text"
                  value={smtpForm.host}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, host: e.target.value }))}
                  className="tactical-input"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label className="tactical-label normal-case text-neutral-400">Port</label>
                <input
                  type="number"
                  value={smtpForm.port}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, port: e.target.value }))}
                  className="tactical-input"
                />
              </div>
              <div className="space-y-1.5 flex flex-col justify-end">
                <span className="tactical-label normal-case text-neutral-400">Security</span>
                <label htmlFor="secure" className="flex items-center gap-2 cursor-pointer text-sm text-neutral-300 font-sans">
                  <input
                    type="checkbox"
                    id="secure"
                    checked={smtpForm.secure}
                    onChange={(e) => setSmtpForm((f) => ({ ...f, secure: e.target.checked }))}
                    className="rounded border-white/20 bg-surface-700 text-primary-500 focus:ring-primary-500/40"
                  />
                  Use TLS/SSL
                </label>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <label className="tactical-label normal-case text-neutral-400">Username</label>
                <input
                  type="text"
                  value={smtpForm.username}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, username: e.target.value }))}
                  className="tactical-input"
                  required
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <label className="tactical-label normal-case text-neutral-400">
                  Password {editingSmtpId && '(leave blank to keep current)'}
                </label>
                <input
                  type="password"
                  value={smtpForm.password}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, password: e.target.value }))}
                  className="tactical-input"
                  required={!editingSmtpId}
                />
              </div>
              <div className="space-y-1.5">
                <label className="tactical-label normal-case text-neutral-400">From email</label>
                <input
                  type="email"
                  value={smtpForm.fromEmail}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, fromEmail: e.target.value }))}
                  className="tactical-input"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label className="tactical-label normal-case text-neutral-400">From name (optional)</label>
                <input
                  type="text"
                  value={smtpForm.fromName}
                  onChange={(e) => setSmtpForm((f) => ({ ...f, fromName: e.target.value }))}
                  className="tactical-input"
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2 rounded-lg border border-white/[0.06] p-4 bg-surface-800/30">
                <p className="text-xs font-semibold text-neutral-300 mb-3 font-heading tracking-tight">Sending pace & rotation (also editable on Email Delivery)</p>
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="space-y-1.5">
                    <label className="tactical-label normal-case text-neutral-400">Rotation weight</label>
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={smtpForm.weight}
                      onChange={(e) => setSmtpForm((f) => ({ ...f, weight: e.target.value }))}
                      className="tactical-input"
                      title="Higher = more often selected when healthy"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="tactical-label normal-case text-neutral-400">Delay after send (ms)</label>
                    <input
                      type="number"
                      min={0}
                      max={120000}
                      value={smtpForm.sendDelayMs}
                      onChange={(e) => setSmtpForm((f) => ({ ...f, sendDelayMs: e.target.value }))}
                      className="tactical-input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="tactical-label normal-case text-neutral-400">Max sends / minute</label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={smtpForm.maxSendsPerMinute}
                      onChange={(e) => setSmtpForm((f) => ({ ...f, maxSendsPerMinute: e.target.value }))}
                      className="tactical-input"
                      title="0 = no cap (per SMTP, enforced by worker)"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="tactical-label normal-case text-neutral-400">Max emails per campaign</label>
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      value={smtpForm.maxSendsPerCampaign}
                      onChange={(e) => setSmtpForm((f) => ({ ...f, maxSendsPerCampaign: e.target.value }))}
                      className="tactical-input"
                      title="0 = no limit. Sending pauses when this many messages are accepted on this server."
                    />
                  </div>
                </div>
              </div>
            </div>
            {smtpError && <p className="text-red-400 text-sm font-medium">{smtpError}</p>}
            <div className="flex gap-2 pt-1">
              <button
                type="submit"
                disabled={createSmtp.isLoading || updateSmtp.isLoading}
                className="tactical-btn-primary rounded text-sm disabled:opacity-50"
              >
                {editingSmtpId ? 'Update' : 'Add server'}
              </button>
              {editingSmtpId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingSmtpId(null);
                    setSmtpError('');
                    setSmtpForm({
                      name: '',
                      host: '',
                      port: '587',
                      secure: false,
                      username: '',
                      password: '',
                      fromEmail: '',
                      fromName: '',
                      weight: '10',
                      sendDelayMs: '0',
                      maxSendsPerMinute: '0', maxSendsPerCampaign: '0',
                    });
                  }}
                  className="tactical-btn-ghost rounded text-sm"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </section>
        )}

        {activeTab === 'delivery' && (
        <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 overflow-hidden">
          <div className="p-6">
            <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-1 flex items-center gap-2 tracking-tight">
              <Icon name="send" size={22} className="text-primary-500/80" /> Email Delivery Settings
            </h2>
            <p className="text-sm text-neutral-500 mb-6">
              How SparkMailer rotates across your SMTP servers and manages delivery.
            </p>

            <div className="space-y-6">
              <SmtpLimitModeCard />

              {/* SMTP Rotation */}
              <div className="rounded-xl bg-surface-700/40 border border-white/[0.06] p-5">
                <div className="flex items-start gap-4">
                  <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-primary-500/20 flex items-center justify-center">
                    <Icon name="sync_alt" size={22} className="text-primary-400" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-neutral-100 mb-1">SMTP rotation &amp; failover</h3>
                    <p className="text-sm text-neutral-400 leading-relaxed">
                      Only an Active server with “Use in campaigns” enabled is used. When a server hits its cap or the connection fails, it is turned off. Automatic rotation continues on the next Active server. Pause and ask stops the campaign so you can activate or choose one. Uncheck <strong className="text-neutral-300 font-medium">Use in campaigns</strong> on the SMTP tab to keep a server out of rotation while you test it.
                    </p>
                  </div>
                </div>
              </div>

              {/* Active SMTP: throttle & rotation */}
              {!smtpLoading && smtpServers.length > 0 && (
                <div className="rounded-xl bg-surface-700/40 border border-white/[0.06] overflow-hidden">
                  <div className="p-5 border-b border-white/[0.06]">
                    <h3 className="font-semibold text-neutral-100 mb-1">Active SMTPs — pacing & throttling</h3>
                    <p className="text-sm text-neutral-500">
                      <strong className="text-neutral-400">Sent</strong> is the number of campaign emails accepted through that server. <strong className="text-neutral-400">Activate</strong> turns a server back on. <strong className="text-neutral-400">Per campaign</strong> is that server’s cap. At the cap, or if the server fails, it becomes Inactive. Use <strong className="text-neutral-400">0</strong> for no per-campaign cap.
                    </p>
                  </div>
                  <ScrollableListRegion ariaLabel="SMTP delivery pacing settings" className="px-2 pb-2">
                    <table className="w-full min-w-[860px] table-fixed border-collapse text-sm">
                      <thead className="sticky top-0 z-10 bg-surface-900/95 backdrop-blur-sm border-b border-white/[0.08]">
                        <tr>
                          <th className="text-left py-3 px-3 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Server</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Health</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Sent</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Weight</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Delay (ms)</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Max/min</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap">Per campaign</th>
                          <th className="text-left py-3 px-2 text-xs font-medium text-neutral-500 font-sans whitespace-nowrap" />
                        </tr>
                      </thead>
                      <tbody>
                        {(smtpServers as SmtpServerItem[]).map((s) => (
                          <SmtpDeliveryControlsRow
                            key={s.id}
                            server={{
                              ...s,
                              weight: s.weight ?? 10,
                              sendDelayMs: s.sendDelayMs ?? 0,
                              maxSendsPerMinute: s.maxSendsPerMinute ?? 0,
                              maxSendsPerCampaign: s.maxSendsPerCampaign ?? 0,
                            }}
                            statusBadge={smtpStatusBadge(s)}
                            isSaving={patchDeliverySettings.isLoading && patchDeliverySettings.variables?.id === s.id}
                            statusBusy={
                              (reactivateSmtp.isLoading && reactivateSmtp.variables === s.id) ||
                              (deactivateSmtp.isLoading && deactivateSmtp.variables === s.id)
                            }
                            saveError={deliverySaveError?.id === s.id ? deliverySaveError.message : null}
                            onActivate={() => reactivateSmtp.mutate(s.id)}
                            onDeactivate={() => deactivateSmtp.mutate(s.id)}
                            onSave={(data) => patchDeliverySettings.mutate({ id: s.id, data })}
                          />
                        ))}
                      </tbody>
                    </table>
                  </ScrollableListRegion>
                </div>
              )}

              {/* Quota & limits */}
              {!meLoading && !meError && me?.quota != null && (
                <div className="rounded-xl bg-surface-700/40 border border-white/[0.06] p-5">
                  <h3 className="font-semibold text-neutral-100 mb-3">Today&apos;s usage</h3>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <div className="flex justify-between text-sm mb-1.5">
                        <span className="text-neutral-500">Emails sent</span>
                        <span className="text-neutral-200 font-medium">{me.quota.emailsUsed} / {me.quota.maxEmailsPerDay}</span>
                      </div>
                      <div className="h-2 rounded-full bg-surface-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-primary-500/80 transition-all"
                          style={{ width: `${Math.min(100, (me.quota.emailsUsed / me.quota.maxEmailsPerDay) * 100)}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-sm mb-1.5">
                        <span className="text-neutral-500">Campaigns</span>
                        <span className="text-neutral-200 font-medium">{me.quota.campaignsUsed} / {me.quota.maxCampaignsPerDay}</span>
                      </div>
                      <div className="h-2 rounded-full bg-surface-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-cyan-500/80 transition-all"
                          style={{ width: `${Math.min(100, (me.quota.campaignsUsed / me.quota.maxCampaignsPerDay) * 100)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Tips */}
              <div className="rounded-xl bg-primary-500/5 border border-primary-500/20 p-5">
                <h3 className="font-semibold text-primary-300 mb-2 flex items-center gap-2">
                  <Icon name="tips_and_updates" size={18} /> Tips
                </h3>
                <ul className="text-sm text-neutral-400 space-y-1.5">
                  <li>• Add multiple SMTP servers to distribute load and improve deliverability.</li>
                  <li>• Use the SMTP Tester to verify each server before campaigns.</li>
                  <li>• Use Activate and Deactivate in this table to turn a server on or off. Inactive servers are skipped until you activate them.</li>
                </ul>
              </div>
            </div>
          </div>
        </section>
        )}

        {activeTab === 'deliverability' && (
        <div className="space-y-6">
          <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 p-6">
            <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-2 flex items-center gap-2 tracking-tight">
              <Icon name="shield" size={20} className="text-primary-500/80" /> Inbox &amp; authentication
            </h2>
            <p className="text-neutral-500 text-sm mb-6 leading-relaxed">
              Inbox placement depends on DNS (SPF, DMARC, DKIM at your mail host), list quality, and sending reputation.
              The checklist below queries public DNS for each unique domain in your SMTP <strong className="text-neutral-400 font-medium">From</strong> addresses.
            </p>
            <DeliverabilityChecklist />
          </section>

          <section className="tactical-card rounded-xl border-t-2 border-t-cyan-500/30 p-6">
            <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-2 flex items-center gap-2 tracking-tight">
              <Icon name="compare_arrows" size={20} className="text-cyan-400/80" /> How sending and tracking work
            </h2>
            <p className="text-neutral-500 text-sm mb-4">
              SparkMailer sends through your SMTP servers and records delivery, bounces, failures, unsubscribes, and spam reports itself.
            </p>
            <EspSmtpGuidance />
          </section>
        </div>
        )}

        {activeTab === 'integrations' && (
        <>
        <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 p-6 mb-6">
          <h2 className="text-lg font-semibold text-neutral-100 mb-4 flex items-center gap-2">
            <Icon name="track_changes" size={22} className="text-primary-500/80" /> Native tracking
          </h2>
          <p className="text-neutral-500 text-sm mb-2">
            Delivery status, bounces, failures, unsubscribes, spam reports, opens, and clicks are recorded by this application.
          </p>
          <p className="text-neutral-400 text-sm">
            Accepted mail is what the receiving server confirmed over SMTP. Permanent recipient rejects are suppressed automatically. Unsubscribe and spam-report links in each message update the suppression list.
          </p>
        </section>

        <section className="tactical-card rounded-xl border-t-2 border-t-primary-500/40 p-6">
          <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-4 flex items-center gap-2 tracking-tight">
            <Icon name="verified" size={20} className="text-primary-500/80" /> License & limits
          </h2>
          <p className="text-neutral-500 text-sm mb-4">
            Your license limits and current usage.
          </p>
          {meLoading && <p className="text-neutral-500 text-sm">Loading…</p>}
          {Boolean(meError) && !meLoading && <p className="text-amber-400 text-sm">Unable to load license and usage.</p>}
          {!meLoading && !meError && (
            <div className="grid sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-neutral-500">Plan</p>
                <p className="text-neutral-100 mt-0.5">{me?.plan?.name ?? '—'}</p>
              </div>
              <div>
                <p className="text-neutral-500">InboxIQ access</p>
                <p className="text-neutral-100 mt-0.5 capitalize">{me?.features?.inboxIq ?? '—'}</p>
              </div>
              <div>
                <p className="text-neutral-500">Max emails per day</p>
                <p className="text-neutral-100 mt-0.5">{me?.quota?.maxEmailsPerDay ?? me?.license?.maxEmailsPerDay ?? '—'}</p>
              </div>
              <div>
                <p className="text-neutral-500">Max campaigns per day</p>
                <p className="text-neutral-100 mt-0.5">{me?.quota?.maxCampaignsPerDay ?? me?.license?.maxCampaignsPerDay ?? '—'}</p>
              </div>
              {me?.quota != null && (
                <>
                  <div>
                    <p className="text-neutral-500">Emails used today</p>
                    <p className="text-neutral-100 mt-0.5">
                      {me.quota.emailsUsed} / {me.quota.maxEmailsPerDay}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Campaigns used today</p>
                    <p className="text-neutral-100 mt-0.5">
                      {me.quota.campaignsUsed} / {me.quota.maxCampaignsPerDay}
                    </p>
                  </div>
                </>
              )}
              <div>
                <p className="text-neutral-500">License status</p>
                <p className="text-neutral-100 mt-0.5 capitalize">{me?.license?.status ?? '—'}</p>
              </div>
              <div>
                <p className="text-neutral-500">License expires</p>
                <p className="text-neutral-100 mt-0.5">
                  {me?.license?.expiresAt
                    ? new Date(me.license.expiresAt).toLocaleDateString()
                    : '—'}
                </p>
              </div>
            </div>
          )}
        </section>
        </>
        )}
      </div>
    </div>
  );
}
