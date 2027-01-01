import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../services/api';
import { useAuthStore } from '../context/authStore';
import Icon from '../components/Icon';
import CurrencyIcon from '../components/CurrencyIcon';
import { resolvePublicFeatures } from '../lib/planFeatures';

type Plan = {
  id: string;
  code: string;
  name: string;
  priceUsd: number;
  durationDays: number;
  maxEmailsPerDay: number;
  maxCampaignsPerDay: number;
  billingLabel: string;
  description: string | null;
  features: { inboxIq: string; sparkmailer: boolean; publicFeatures?: string[] };
};

type Method = { id: string; code: string; name: string; network: string; decimals: number };

type Invoice = {
  id: string;
  status: string;
  walletAddress: string;
  qrImageData: string | null;
  cryptoAmount: string;
  priceUsd: number;
  expiresAt: string;
  txHash: string | null;
  confirmations: number;
  reviewNote: string | null;
  plan: { code: string; name: string };
  currency: { code: string; name: string; network: string; minConfirmations: number };
};

export default function CheckoutPage() {
  const { planCode, invoiceId } = useParams();
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);
  const updateCurrentUser = useAuthStore((s) => s.updateCurrentUser);
  const userAuth = useAuthStore((s) => s.userAuth);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [currencyId, setCurrencyId] = useState('');
  const [txHash, setTxHash] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<'address' | 'amount' | null>(null);

  const paying = Boolean(invoiceId);

  const { data: plans = [] } = useQuery<Plan[]>(['public-plans'], () => api.get('/plans').then((r) => r.data), {
    retry: 1,
  });
  const { data: methodsData, isFetched: methodsFetched } = useQuery<{ checkoutAvailable: boolean; methods: Method[] }>(
    ['billing-methods'],
    () => api.get('/billing/methods').then((r) => r.data),
    { retry: 1 }
  );

  const fallbackPlans: Plan[] = [
    { id: 'popular', code: 'POPULAR', name: 'Popular', priceUsd: 100, durationDays: 365, maxEmailsPerDay: 2000, maxCampaignsPerDay: 10, billingLabel: 'one-time', description: null, features: { inboxIq: 'standard', sparkmailer: true } },
    { id: 'pro', code: 'PRO', name: 'Pro', priceUsd: 250, durationDays: 365, maxEmailsPerDay: 5000, maxCampaignsPerDay: 25, billingLabel: 'one-time', description: null, features: { inboxIq: 'full', sparkmailer: true } },
    { id: 'enterprise', code: 'ENTERPRISE', name: 'Enterprise', priceUsd: 500, durationDays: 365, maxEmailsPerDay: 10000, maxCampaignsPerDay: 50, billingLabel: '/ 12 months', description: null, features: { inboxIq: 'full', sparkmailer: true } },
  ];
  const plan = useMemo(() => {
    const source = plans.length > 0 ? plans : fallbackPlans;
    return source.find((p) => p.code.toLowerCase() === (planCode || '').toLowerCase()) ?? null;
  }, [plans, planCode]);

  const { data: invoiceState, refetch } = useQuery<{ invoice: Invoice; activated: boolean }>(
    ['billing-invoice', invoiceId],
    () => api.get(`/billing/invoices/${invoiceId}`).then((r) => r.data),
    {
      enabled: paying && Boolean(userAuth?.accessToken),
      refetchInterval: (data) => (data?.invoice?.status === 'PAID' ? false : 8000),
    }
  );

  const invoice = invoiceState?.invoice ?? null;

  useEffect(() => {
    if (invoiceState?.activated || invoice?.status === 'PAID') {
      void api.get('/auth/me').then(({ data }) => {
        updateCurrentUser({
          licenseId: data.licenseId ?? null,
          planId: data.planId ?? null,
          pendingInvoiceId: null,
        });
        navigate('/', { replace: true });
      });
    }
  }, [invoiceState?.activated, invoice?.status, navigate, updateCurrentUser]);

  const checkout = useMutation(
    () =>
      api.post('/billing/checkout', {
        email: email.trim().toLowerCase(),
        password,
        name: name.trim() || undefined,
        planCode: plan?.code,
        currencyId,
      }),
    {
      onSuccess: ({ data }) => {
        setAuth(data.accessToken, data.refreshToken, data.user);
        navigate(`/checkout/pay/${data.invoice.id}`, { replace: true });
      },
      onError: (err: unknown) => setError(apiErrorMessage(err, 'Checkout failed')),
    }
  );

  const submitTx = useMutation(
    () => api.post(`/billing/invoices/${invoiceId}/submit`, { txHash: txHash.trim() }),
    {
      onSuccess: ({ data }) => {
        setError('');
        if (data.activated && data.accessToken && data.user) {
          setAuth(data.accessToken, data.refreshToken ?? userAuth?.refreshToken ?? '', data.user);
          navigate('/', { replace: true });
          return;
        }
        void refetch();
      },
      onError: (err: unknown) => setError(apiErrorMessage(err, 'Could not verify payment')),
    }
  );

  const copy = async (value: string, kind: 'address' | 'amount') => {
    await navigator.clipboard.writeText(value);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  };

  if (paying) {
    return (
      <div className="min-h-screen bg-transparent text-neutral-100 px-4 py-12 premium-page">
        <div className="max-w-xl mx-auto">
          <Link to="/" className="text-sm text-neutral-500 hover:text-neutral-300 transition-colors">Back to home</Link>
          <h1 className="font-heading text-3xl font-bold mt-6 mb-2">Complete crypto payment</h1>
          <p className="text-neutral-500 mb-8">Send the exact amount, then paste the transaction hash.</p>
          {!userAuth?.accessToken ? (
            <p className="text-amber-400">Sign in to view this invoice.</p>
          ) : !invoice ? (
            <p className="text-neutral-500">Loading invoice…</p>
          ) : (
            <div className="tactical-card rounded-2xl p-6 space-y-5 border-t-2 border-t-primary-500/40">
              <div>
                <p className="text-neutral-500 text-sm">Plan</p>
                <p className="text-neutral-100 font-semibold">{invoice.plan.name} · ${invoice.priceUsd}</p>
              </div>
              <div>
                <p className="text-neutral-500 text-sm">Pay with</p>
                <p className="text-neutral-100 inline-flex items-center gap-2">
                  <CurrencyIcon code={invoice.currency.code} network={invoice.currency.network} size={28} />
                  {invoice.currency.name} ({invoice.currency.network})
                </p>
              </div>
              <div>
                <p className="text-neutral-500 text-sm">Amount</p>
                <div className="flex items-center gap-2">
                  <CurrencyIcon code={invoice.currency.code} network={invoice.currency.network} size={22} />
                  <p className="font-mono text-lg text-primary-400">{invoice.cryptoAmount} {invoice.currency.code}</p>
                  <button type="button" className="text-neutral-500 hover:text-neutral-200" onClick={() => void copy(invoice.cryptoAmount, 'amount')}>
                    <Icon name="content_copy" size={16} />
                  </button>
                  {copied === 'amount' && <span className="text-xs text-primary-400">Copied</span>}
                </div>
              </div>
              <div>
                <p className="text-neutral-500 text-sm">Wallet address</p>
                {invoice.qrImageData && (
                  <div className="mt-3 mb-3 flex flex-col items-center gap-2">
                    <img
                      src={invoice.qrImageData}
                      alt={`${invoice.currency.code} wallet QR code`}
                      className="h-48 w-48 rounded-xl bg-white object-contain p-2 shadow-lg"
                    />
                    <p className="text-xs text-neutral-500">Scan this QR code to pay</p>
                  </div>
                )}
                <div className="flex items-start gap-2">
                  <p className="font-mono text-sm break-all text-neutral-100">{invoice.walletAddress}</p>
                  <button type="button" className="text-neutral-500 hover:text-neutral-200 shrink-0" onClick={() => void copy(invoice.walletAddress, 'address')}>
                    <Icon name="content_copy" size={16} />
                  </button>
                </div>
                {copied === 'address' && <span className="text-xs text-primary-400">Copied</span>}
              </div>
              <p className="text-xs text-neutral-500">
                Status: {invoice.status.replace(/_/g, ' ')} · expires {new Date(invoice.expiresAt).toLocaleString()}
                {invoice.confirmations ? ` · ${invoice.confirmations} confirmations` : ''}
              </p>
              {invoice.reviewNote && <p className="text-sm text-amber-400">{invoice.reviewNote}</p>}
              <div>
                <label className="tactical-label mb-1.5 normal-case text-neutral-400">Transaction hash</label>
                <input
                  value={txHash}
                  onChange={(e) => setTxHash(e.target.value)}
                  className="tactical-input px-4 py-3 rounded font-mono"
                  placeholder="Paste the transaction hash"
                />
              </div>
              {error && <p className="text-sm text-red-400">{error}</p>}
              <button
                type="button"
                disabled={submitTx.isLoading || txHash.trim().length < 8}
                onClick={() => submitTx.mutate()}
                className="tactical-btn-primary w-full py-3 rounded disabled:opacity-50"
              >
                {submitTx.isLoading ? 'Verifying…' : 'I have paid'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-transparent text-neutral-100 px-4 py-12 premium-page">
      <div className="max-w-xl mx-auto">
        <Link to="/" className="text-sm text-neutral-500 hover:text-neutral-300 transition-colors">Back to home</Link>
        <h1 className="font-heading text-3xl font-bold mt-6 mb-2">Checkout</h1>
        <p className="text-neutral-500 mb-8">Create your account and pay with cryptocurrency.</p>
        {!plan ? (
          <p className="text-neutral-500">Loading plan…</p>
        ) : (
          <form
            className="tactical-card rounded-2xl p-6 space-y-4 border-t-2 border-t-primary-500/40"
            onSubmit={(e) => {
              e.preventDefault();
              setError('');
              checkout.mutate();
            }}
          >
            <div>
              <p className="text-neutral-500 text-sm">Selected plan</p>
              <p className="text-xl font-semibold">{plan.name} · ${plan.priceUsd} <span className="text-sm text-neutral-500">{plan.billingLabel}</span></p>
              <ul className="mt-3 space-y-1.5">
                {resolvePublicFeatures(plan.features, {
                  maxEmailsPerDay: plan.maxEmailsPerDay,
                  maxCampaignsPerDay: plan.maxCampaignsPerDay,
                  durationDays: plan.durationDays,
                  inboxIq: plan.features.inboxIq,
                }).map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-neutral-400">
                    <Icon name="check_circle" size={16} className="text-primary-500/80 shrink-0 mt-0.5" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <label className="tactical-label mb-1.5 normal-case text-neutral-400">Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="tactical-input px-4 py-3 rounded" required />
            </div>
            <div>
              <label className="tactical-label mb-1.5 normal-case text-neutral-400">Name</label>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="tactical-input px-4 py-3 rounded" />
            </div>
            <div>
              <label className="tactical-label mb-1.5 normal-case text-neutral-400">Password</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} className="tactical-input px-4 py-3 rounded" required />
            </div>
            <div>
              <label className="tactical-label mb-1.5 normal-case text-neutral-400">Cryptocurrency</label>
              <div className="grid gap-2">
                {(methodsData?.methods ?? []).map((method) => {
                  const selected = currencyId === method.id;
                  return (
                    <button
                      key={method.id}
                      type="button"
                      onClick={() => setCurrencyId(method.id)}
                      className={`coin-chip w-full justify-start rounded-xl px-3 py-3 ${selected ? 'coin-chip-active' : ''}`}
                    >
                      <CurrencyIcon code={method.code} network={method.network} size={28} />
                      <span className="text-left">
                        <span className="block text-neutral-100">{method.name}</span>
                        <span className="block text-xs text-neutral-500">{method.code} · {method.network}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <input type="hidden" value={currencyId} required readOnly />
              {methodsFetched && !methodsData?.checkoutAvailable && (
                <p className="text-amber-400 text-sm mt-2">Crypto checkout is not configured yet. Please contact support.</p>
              )}
            </div>
            {error && <p className="text-sm text-red-400">{error}</p>}
            <button
              type="submit"
              disabled={checkout.isLoading || !methodsData?.checkoutAvailable || !currencyId}
              className="tactical-btn-primary w-full py-3 rounded disabled:opacity-50"
            >
              {checkout.isLoading ? 'Creating invoice…' : 'Continue to payment'}
            </button>
            <p className="text-center text-sm text-neutral-500">
              Already paid?{' '}
              <Link to="/login" className="text-primary-400">Sign in</Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
