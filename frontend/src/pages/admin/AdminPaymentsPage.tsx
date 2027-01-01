import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../../services/api';
import Icon from '../../components/Icon';
import { ScrollableListRegion } from '../../components/ScrollableListRegion';

type Wallet = { id: string; address: string; label: string | null; enabled: boolean };
type Currency = {
  id: string;
  code: string;
  name: string;
  network: string;
  decimals: number;
  contractAddress: string | null;
  explorerType: string;
  explorerBaseUrl: string;
  hasApiKey: boolean;
  minConfirmations: number;
  coingeckoId: string | null;
  enabled: boolean;
  wallets: Wallet[];
};
type Invoice = {
  id: string;
  status: string;
  walletAddress: string;
  cryptoAmount: string;
  priceUsd: number;
  txHash: string | null;
  confirmations: number;
  reviewNote: string | null;
  createdAt: string;
  user: { email: string };
  plan: { name: string };
  currency: { code: string; network: string };
};
type Settings = {
  invoiceTtlMinutes: number;
  underpayTolerancePercent: number;
  autoVerify: boolean;
  rateSource: string;
};
type Plan = {
  id: string;
  code: string;
  name: string;
  priceUsd: number;
  maxEmailsPerDay: number;
  features: { inboxIq: string };
};

const emptyCurrency = {
  code: '',
  name: '',
  network: '',
  decimals: 8,
  contractAddress: '',
  explorerType: 'mempool',
  explorerBaseUrl: '',
  explorerApiKey: '',
  minConfirmations: 1,
  coingeckoId: '',
  enabled: false,
};

export default function AdminPaymentsPage() {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [currencyForm, setCurrencyForm] = useState(emptyCurrency);
  const [walletDrafts, setWalletDrafts] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState('all');

  const { data: currencies = [] } = useQuery<Currency[]>(['admin-currencies'], () =>
    api.get('/admin/payments/currencies').then((r) => r.data)
  );
  const { data: settings } = useQuery<Settings>(['admin-payment-settings'], () =>
    api.get('/admin/payments/settings').then((r) => r.data)
  );
  const { data: invoices = [] } = useQuery<Invoice[]>(['admin-invoices'], () =>
    api.get('/admin/payments/invoices').then((r) => r.data)
  );
  const { data: plans = [] } = useQuery<Plan[]>(['admin-plans'], () => api.get('/admin/plans').then((r) => r.data));

  const [settingsForm, setSettingsForm] = useState<Settings | null>(null);
  const currentSettings = settingsForm ?? settings ?? null;

  const invalidate = () => {
    void queryClient.invalidateQueries(['admin-currencies']);
    void queryClient.invalidateQueries(['admin-payment-settings']);
    void queryClient.invalidateQueries(['admin-invoices']);
    void queryClient.invalidateQueries(['admin-plans']);
  };

  const saveSettings = useMutation(
    () => api.put('/admin/payments/settings', currentSettings),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Could not save settings')) }
  );
  const createCurrency = useMutation(
    () => api.post('/admin/payments/currencies', { ...currencyForm, contractAddress: currencyForm.contractAddress || null, coingeckoId: currencyForm.coingeckoId || null }),
    {
      onSuccess: () => {
        setCurrencyForm(emptyCurrency);
        setError('');
        invalidate();
      },
      onError: (err) => setError(apiErrorMessage(err, 'Could not add currency')),
    }
  );
  const updateCurrency = useMutation(
    ({ id, data }: { id: string; data: Record<string, unknown> }) => api.patch(`/admin/payments/currencies/${id}`, data),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Could not update currency')) }
  );
  const addWallet = useMutation(
    ({ currencyId, address }: { currencyId: string; address: string }) => api.post('/admin/payments/wallets', { currencyId, address }),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Could not add wallet')) }
  );
  const updateWallet = useMutation(
    ({ id, data }: { id: string; data: Record<string, unknown> }) => api.patch(`/admin/payments/wallets/${id}`, data),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Could not update wallet')) }
  );
  const invoiceAction = useMutation(
    ({ id, action }: { id: string; action: 'retry' | 'confirm' | 'reject' }) => api.post(`/admin/payments/invoices/${id}/${action}`),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Invoice action failed')) }
  );
  const updatePlan = useMutation(
    ({ id, data }: { id: string; data: Record<string, unknown> }) => api.patch(`/admin/plans/${id}`, data),
    { onSuccess: () => { setError(''); invalidate(); }, onError: (err) => setError(apiErrorMessage(err, 'Could not update plan')) }
  );

  const filteredInvoices = useMemo(
    () => (statusFilter === 'all' ? invoices : invoices.filter((invoice) => invoice.status === statusFilter)),
    [invoices, statusFilter]
  );

  return (
    <div className="p-8">
      <div className="max-w-7xl mx-auto space-y-8">
        <div>
          <h1 className="tactical-heading text-2xl">Crypto payments</h1>
          <p className="text-neutral-500 mt-1 font-medium">
            Manage plans, supported coins, wallet addresses, payment settings, and incoming transactions.
          </p>
        </div>
        {error && <p className="text-sm text-red-400">{error}</p>}

        <section className="tactical-card rounded-lg p-6 border-t-2 border-t-primary-500/40 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-heading text-lg font-semibold flex items-center gap-2"><Icon name="sell" size={20} /> Plans</h2>
            <Link to="/admin/plans" className="text-sm text-primary-400">Open full plan editor</Link>
          </div>
          <div className="grid md:grid-cols-3 gap-4">
            {plans.map((plan) => (
              <div key={plan.id} className="rounded-lg border border-white/[0.08] p-4 space-y-2">
                <p className="font-semibold">{plan.name}</p>
                <label className="text-xs text-neutral-500">Price USD</label>
                <input
                  type="number"
                  defaultValue={plan.priceUsd}
                  className="tactical-input"
                  onBlur={(e) => updatePlan.mutate({ id: plan.id, data: { priceUsd: Number(e.target.value) } })}
                />
                <p className="text-xs text-neutral-500">InboxIQ: {plan.features.inboxIq} · {plan.maxEmailsPerDay.toLocaleString()} emails/day</p>
              </div>
            ))}
          </div>
        </section>

        {currentSettings && (
          <section className="tactical-card rounded-lg p-6 space-y-4">
            <h2 className="font-heading text-lg font-semibold flex items-center gap-2"><Icon name="tune" size={20} /> Payment settings</h2>
            <div className="grid sm:grid-cols-3 gap-4">
              <div>
                <label className="tactical-label mb-1.5 normal-case text-neutral-400">Invoice TTL (minutes)</label>
                <input
                  type="number"
                  className="tactical-input"
                  value={currentSettings.invoiceTtlMinutes}
                  onChange={(e) => setSettingsForm({ ...currentSettings, invoiceTtlMinutes: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="tactical-label mb-1.5 normal-case text-neutral-400">Underpay tolerance %</label>
                <input
                  type="number"
                  className="tactical-input"
                  value={currentSettings.underpayTolerancePercent}
                  onChange={(e) => setSettingsForm({ ...currentSettings, underpayTolerancePercent: Number(e.target.value) })}
                />
              </div>
              <label className="flex items-center gap-2 mt-6 text-sm text-neutral-300">
                <input
                  type="checkbox"
                  checked={currentSettings.autoVerify}
                  onChange={(e) => setSettingsForm({ ...currentSettings, autoVerify: e.target.checked })}
                />
                Auto-verify on explorer
              </label>
            </div>
            <button type="button" className="tactical-btn-primary rounded text-sm" onClick={() => saveSettings.mutate()}>
              Save settings
            </button>
          </section>
        )}

        <section className="tactical-card rounded-lg p-6 space-y-4">
          <h2 className="font-heading text-lg font-semibold flex items-center gap-2"><Icon name="currency_bitcoin" size={20} /> Cryptocurrencies & wallets</h2>
          <div className="space-y-4">
            {currencies.map((currency) => (
              <div key={currency.id} className="rounded-lg border border-white/[0.08] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold">{currency.name}</p>
                    <p className="text-xs text-neutral-500">{currency.code} · {currency.network} · {currency.explorerType}</p>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={currency.enabled}
                      onChange={(e) => updateCurrency.mutate({ id: currency.id, data: { enabled: e.target.checked } })}
                    />
                    Enabled
                  </label>
                </div>
                <div className="grid md:grid-cols-2 gap-3">
                  <input
                    className="tactical-input"
                    defaultValue={currency.explorerBaseUrl}
                    onBlur={(e) => updateCurrency.mutate({ id: currency.id, data: { explorerBaseUrl: e.target.value } })}
                  />
                  <input
                    className="tactical-input"
                    type="number"
                    defaultValue={currency.minConfirmations}
                    onBlur={(e) => updateCurrency.mutate({ id: currency.id, data: { minConfirmations: Number(e.target.value) } })}
                  />
                  <input
                    className="tactical-input"
                    placeholder={currency.hasApiKey ? 'API key saved — enter a new key to replace' : 'Explorer API key (optional)'}
                    onBlur={(e) => {
                      if (e.target.value.trim()) updateCurrency.mutate({ id: currency.id, data: { explorerApiKey: e.target.value.trim() } });
                    }}
                  />
                </div>
                <div className="space-y-2">
                  {currency.wallets.map((wallet) => (
                    <div key={wallet.id} className="flex flex-wrap items-center gap-2">
                      <input
                        className="tactical-input flex-1 font-mono text-sm"
                        defaultValue={wallet.address}
                        onBlur={(e) => updateWallet.mutate({ id: wallet.id, data: { address: e.target.value } })}
                      />
                      <label className="text-xs text-neutral-400 flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={wallet.enabled}
                          onChange={(e) => updateWallet.mutate({ id: wallet.id, data: { enabled: e.target.checked } })}
                        />
                        On
                      </label>
                    </div>
                  ))}
                  <div className="flex gap-2">
                    <input
                      className="tactical-input flex-1 font-mono text-sm"
                      placeholder="Add wallet address"
                      value={walletDrafts[currency.id] ?? ''}
                      onChange={(e) => setWalletDrafts((prev) => ({ ...prev, [currency.id]: e.target.value }))}
                    />
                    <button
                      type="button"
                      className="tactical-btn-ghost rounded text-sm"
                      onClick={() => {
                        const address = (walletDrafts[currency.id] ?? '').trim();
                        if (!address) return;
                        addWallet.mutate({ currencyId: currency.id, address });
                        setWalletDrafts((prev) => ({ ...prev, [currency.id]: '' }));
                      }}
                    >
                      Add wallet
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-3 gap-3 pt-4 border-t border-white/[0.08]">
            <input className="tactical-input" placeholder="Code (BTC)" value={currencyForm.code} onChange={(e) => setCurrencyForm({ ...currencyForm, code: e.target.value })} />
            <input className="tactical-input" placeholder="Name" value={currencyForm.name} onChange={(e) => setCurrencyForm({ ...currencyForm, name: e.target.value })} />
            <input className="tactical-input" placeholder="Network" value={currencyForm.network} onChange={(e) => setCurrencyForm({ ...currencyForm, network: e.target.value })} />
            <input className="tactical-input" placeholder="Explorer URL" value={currencyForm.explorerBaseUrl} onChange={(e) => setCurrencyForm({ ...currencyForm, explorerBaseUrl: e.target.value })} />
            <select className="tactical-input" value={currencyForm.explorerType} onChange={(e) => setCurrencyForm({ ...currencyForm, explorerType: e.target.value })}>
              <option value="mempool">mempool</option>
              <option value="etherscan">etherscan</option>
              <option value="evm_rpc">evm_rpc</option>
              <option value="trongrid">trongrid</option>
            </select>
            <button type="button" className="tactical-btn-primary rounded text-sm" onClick={() => createCurrency.mutate()}>
              Add currency
            </button>
          </div>
        </section>

        <section className="tactical-card rounded-lg overflow-hidden">
          <div className="p-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-heading text-lg font-semibold">Transactions</h2>
            <select className="tactical-input w-auto" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              {['all', 'PENDING', 'AWAITING_CONFIRMATIONS', 'PAID', 'UNDERPAID', 'REJECTED', 'EXPIRED'].map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </div>
          <ScrollableListRegion ariaLabel="Crypto invoices">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="text-left text-neutral-500">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4">Amount</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Tx</th>
                  <th className="py-3 px-4">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvoices.map((invoice) => (
                  <tr key={invoice.id} className="border-t border-white/[0.06]">
                    <td className="py-3 px-4">{invoice.user.email}</td>
                    <td className="py-3 px-4">{invoice.plan.name}</td>
                    <td className="py-3 px-4 font-mono">{invoice.cryptoAmount} {invoice.currency.code}</td>
                    <td className="py-3 px-4">{invoice.status}</td>
                    <td className="py-3 px-4 font-mono text-xs truncate max-w-[180px]" title={invoice.txHash ?? ''}>{invoice.txHash ?? '—'}</td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="text-primary-400" onClick={() => invoiceAction.mutate({ id: invoice.id, action: 'retry' })}>Retry</button>
                        <button type="button" className="text-emerald-400" onClick={() => invoiceAction.mutate({ id: invoice.id, action: 'confirm' })}>Confirm</button>
                        <button type="button" className="text-red-400" onClick={() => invoiceAction.mutate({ id: invoice.id, action: 'reject' })}>Reject</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableListRegion>
        </section>
      </div>
    </div>
  );
}
