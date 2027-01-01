import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, apiErrorMessage } from '../services/api';
import { useAuthStore } from '../context/authStore';
import Icon from '../components/Icon';
import CurrencyIcon from '../components/CurrencyIcon';
import TelegramSupportLink from '../components/TelegramSupportLink';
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

const FALLBACK_PLANS: Plan[] = [
  { id: 'popular', code: 'POPULAR', name: 'Popular', priceUsd: 100, durationDays: 365, maxEmailsPerDay: 2000, maxCampaignsPerDay: 10, billingLabel: 'one-time', description: null, features: { inboxIq: 'standard', sparkmailer: true } },
  { id: 'pro', code: 'PRO', name: 'Pro', priceUsd: 250, durationDays: 365, maxEmailsPerDay: 5000, maxCampaignsPerDay: 25, billingLabel: 'one-time', description: null, features: { inboxIq: 'full', sparkmailer: true } },
  { id: 'enterprise', code: 'ENTERPRISE', name: 'Enterprise', priceUsd: 500, durationDays: 365, maxEmailsPerDay: 10000, maxCampaignsPerDay: 50, billingLabel: '/ 12 months', description: null, features: { inboxIq: 'full', sparkmailer: true } },
];

function formatCountdown(ms: number) {
  if (ms <= 0) return 'Expired';
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function CheckoutAtmosphere() {
  return (
    <div className="checkout-atmosphere" aria-hidden>
      <div className="checkout-grid" />
      <div className="checkout-orb checkout-orb-a" />
      <div className="checkout-orb checkout-orb-b" />
      <div className="checkout-scan" />
      <svg className="checkout-network" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
        <g className="checkout-network-lines">
          <path d="M80 120 L260 210 L420 90 L610 180 L820 70 L1040 160" />
          <path d="M40 420 L220 360 L390 470 L560 340 L760 430 L980 310 L1160 390" />
          <path d="M120 680 L300 590 L490 700 L680 560 L900 650 L1100 540" />
        </g>
        <g className="checkout-network-nodes">
          <circle cx="80" cy="120" r="3" />
          <circle cx="260" cy="210" r="3.5" />
          <circle cx="420" cy="90" r="3" />
          <circle cx="610" cy="180" r="4" />
          <circle cx="820" cy="70" r="3" />
          <circle cx="1040" cy="160" r="3.5" />
          <circle cx="220" cy="360" r="3" />
          <circle cx="560" cy="340" r="3.5" />
          <circle cx="980" cy="310" r="3" />
          <circle cx="300" cy="590" r="3" />
          <circle cx="680" cy="560" r="3.5" />
          <circle cx="1100" cy="540" r="3" />
        </g>
      </svg>
      <div className="checkout-terminal">
        <span>$ billing.route --secure</span>
        <span>queue.confirmations: watching</span>
        <span>smtp.engine: standby</span>
      </div>
    </div>
  );
}

function StepRail({ step }: { step: 1 | 2 | 3 }) {
  const items = [
    { n: 1, label: 'Plan' },
    { n: 2, label: 'Account' },
    { n: 3, label: 'Payment' },
  ] as const;
  return (
    <ol className="checkout-steps">
      {items.map((item, index) => {
        const active = step === item.n;
        const done = step > item.n;
        return (
          <li key={item.n} className={`checkout-step ${active ? 'is-active' : ''} ${done ? 'is-done' : ''}`}>
            <span className="checkout-step-index">{done ? '✓' : item.n}</span>
            <span>{item.label}</span>
            {index < items.length - 1 && <span className="checkout-step-line" />}
          </li>
        );
      })}
    </ol>
  );
}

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
  const [now, setNow] = useState(Date.now());

  const paying = Boolean(invoiceId);

  const { data: plans = [] } = useQuery<Plan[]>(['public-plans'], () => api.get('/plans').then((r) => r.data), {
    retry: 1,
  });
  const { data: methodsData, isFetched: methodsFetched } = useQuery<{ checkoutAvailable: boolean; methods: Method[] }>(
    ['billing-methods'],
    () => api.get('/billing/methods').then((r) => r.data),
    { retry: 1 }
  );

  const plan = useMemo(() => {
    const source = plans.length > 0 ? plans : FALLBACK_PLANS;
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
    if (!paying) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [paying]);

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

  const remainingMs = invoice ? new Date(invoice.expiresAt).getTime() - now : 0;
  const selectedMethod = (methodsData?.methods ?? []).find((method) => method.id === currencyId) ?? null;

  return (
    <div className="checkout-page">
      <CheckoutAtmosphere />
      <div className="relative z-10 mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-neutral-500 hover:text-neutral-200 transition-colors">
            <Icon name="arrow_back" size={18} />
            Back to home
          </Link>
          <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-primary-400/80">
            SparkMailer billing node
          </p>
        </div>

        <div className="mb-8 max-w-2xl">
          <p className="font-mono text-xs text-cyan-400/80 mb-2">secure.checkout / crypto</p>
          <h1 className="font-heading text-3xl sm:text-4xl font-bold tracking-tight">
            {paying ? 'Complete crypto payment' : 'Checkout'}
          </h1>
          <p className="mt-2 text-neutral-400">
            {paying
              ? 'Send the exact amount, then paste the transaction hash to activate your license.'
              : 'Create your account and pay with cryptocurrency. Access unlocks after confirmation.'}
          </p>
        </div>

        <StepRail step={paying ? 3 : 2} />

        {paying ? (
          <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <aside className="checkout-panel checkout-panel-side">
              <p className="checkout-kicker">Invoice status</p>
              {!userAuth?.accessToken ? (
                <p className="text-amber-400">Sign in to view this invoice.</p>
              ) : !invoice ? (
                <div className="space-y-3">
                  <div className="checkout-skeleton h-8 w-40" />
                  <div className="checkout-skeleton h-24 w-full" />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-neutral-500 text-sm">Plan</p>
                      <p className="text-xl font-semibold">{invoice.plan.name}</p>
                    </div>
                    <span className={`checkout-status ${invoice.status === 'PAID' ? 'is-paid' : ''}`}>
                      <span className="checkout-status-dot" />
                      {invoice.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    <div className="checkout-metric">
                      <p>Amount due</p>
                      <strong>${invoice.priceUsd}</strong>
                    </div>
                    <div className="checkout-metric">
                      <p>Expires in</p>
                      <strong className={remainingMs < 5 * 60 * 1000 ? 'text-amber-300' : ''}>
                        {formatCountdown(remainingMs)}
                      </strong>
                    </div>
                  </div>
                  <div className="mt-5 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-3">
                    <CurrencyIcon code={invoice.currency.code} network={invoice.currency.network} size={32} />
                    <div>
                      <p className="text-sm text-neutral-100">{invoice.currency.name}</p>
                      <p className="text-xs text-neutral-500">{invoice.currency.network}</p>
                    </div>
                  </div>
                  <ul className="mt-5 space-y-2 text-sm text-neutral-400">
                    <li className="flex items-center gap-2"><Icon name="lock" size={16} className="text-primary-400" /> Encrypted invoice session</li>
                    <li className="flex items-center gap-2"><Icon name="verified" size={16} className="text-primary-400" /> {invoice.currency.minConfirmations} confirmations required</li>
                    <li className="flex items-center gap-2"><Icon name="bolt" size={16} className="text-primary-400" /> License activates after payment</li>
                  </ul>
                </>
              )}
            </aside>

            <section className="checkout-panel">
              {!userAuth?.accessToken ? (
                <p className="text-amber-400">Sign in to view this invoice.</p>
              ) : !invoice ? (
                <p className="text-neutral-500">Loading invoice…</p>
              ) : (
                <div className="space-y-5">
                  <div>
                    <p className="checkout-kicker">Exact amount</p>
                    <div className="checkout-copy-row">
                      <CurrencyIcon code={invoice.currency.code} network={invoice.currency.network} size={24} />
                      <p className="font-mono text-lg text-primary-300">{invoice.cryptoAmount} {invoice.currency.code}</p>
                      <button type="button" className="checkout-icon-btn" onClick={() => void copy(invoice.cryptoAmount, 'amount')} aria-label="Copy amount">
                        <Icon name={copied === 'amount' ? 'check' : 'content_copy'} size={16} />
                      </button>
                      {copied === 'amount' && <span className="text-xs text-primary-400 checkout-pop">Copied</span>}
                    </div>
                  </div>

                  <div>
                    <p className="checkout-kicker">Wallet address</p>
                    {invoice.qrImageData && (
                      <div className="checkout-qr-wrap">
                        <img
                          src={invoice.qrImageData}
                          alt={`${invoice.currency.code} wallet QR code`}
                          className="h-48 w-48 rounded-xl bg-white object-contain p-2"
                        />
                        <p className="text-xs text-neutral-500">Scan this QR code to pay</p>
                      </div>
                    )}
                    <div className="checkout-copy-row items-start">
                      <p className="font-mono text-sm break-all text-neutral-100">{invoice.walletAddress}</p>
                      <button type="button" className="checkout-icon-btn shrink-0" onClick={() => void copy(invoice.walletAddress, 'address')} aria-label="Copy wallet address">
                        <Icon name={copied === 'address' ? 'check' : 'content_copy'} size={16} />
                      </button>
                    </div>
                    {copied === 'address' && <span className="text-xs text-primary-400 checkout-pop">Copied</span>}
                  </div>

                  <p className="text-xs text-neutral-500">
                    Expires {new Date(invoice.expiresAt).toLocaleString()}
                    {invoice.confirmations ? ` · ${invoice.confirmations} confirmations` : ''}
                  </p>
                  {invoice.reviewNote && <p className="text-sm text-amber-400">{invoice.reviewNote}</p>}

                  <div>
                    <label className="tactical-label mb-1.5 normal-case text-neutral-400">Transaction hash</label>
                    <input
                      value={txHash}
                      onChange={(e) => setTxHash(e.target.value)}
                      className="tactical-input px-4 py-3 rounded-xl font-mono"
                      placeholder="Paste the transaction hash"
                    />
                  </div>
                  {error && <p className="text-sm text-red-400 checkout-shake">{error}</p>}
                  <button
                    type="button"
                    disabled={submitTx.isLoading || txHash.trim().length < 8}
                    onClick={() => submitTx.mutate()}
                    className="checkout-submit"
                  >
                    {submitTx.isLoading ? 'Verifying payment…' : 'I have paid'}
                  </button>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
            <aside className="checkout-panel checkout-panel-side">
              {!plan ? (
                <p className="text-neutral-500">Loading plan…</p>
              ) : (
                <>
                  <p className="checkout-kicker">Selected plan</p>
                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <h2 className="font-heading text-2xl font-bold">{plan.name}</h2>
                      <p className="text-sm text-neutral-500 mt-1">{plan.billingLabel}</p>
                    </div>
                    <p className="font-heading text-3xl text-primary-300">${plan.priceUsd}</p>
                  </div>
                  {plan.description && <p className="mt-3 text-sm text-neutral-400">{plan.description}</p>}
                  <ul className="mt-5 space-y-2">
                    {resolvePublicFeatures(plan.features, {
                      maxEmailsPerDay: plan.maxEmailsPerDay,
                      maxCampaignsPerDay: plan.maxCampaignsPerDay,
                      durationDays: plan.durationDays,
                      inboxIq: plan.features.inboxIq,
                    }).map((item) => (
                      <li key={item} className="flex items-start gap-2 text-sm text-neutral-300">
                        <Icon name="check_circle" size={16} className="text-primary-500/80 shrink-0 mt-0.5" />
                        {item}
                      </li>
                    ))}
                  </ul>
                  {selectedMethod && (
                    <div className="mt-6 flex items-center gap-3 rounded-xl border border-primary-500/20 bg-primary-500/10 px-3 py-3 checkout-pop">
                      <CurrencyIcon code={selectedMethod.code} network={selectedMethod.network} size={28} />
                      <div>
                        <p className="text-sm text-neutral-100">Paying with {selectedMethod.name}</p>
                        <p className="text-xs text-neutral-400">{selectedMethod.code} · {selectedMethod.network}</p>
                      </div>
                    </div>
                  )}
                </>
              )}
            </aside>

            <section className="checkout-panel">
              {!plan ? (
                <p className="text-neutral-500">Loading plan…</p>
              ) : (
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setError('');
                    checkout.mutate();
                  }}
                >
                  <p className="checkout-kicker">Account details</p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="tactical-label mb-1.5 normal-case text-neutral-400">Email</label>
                      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="tactical-input px-4 py-3 rounded-xl" required />
                    </div>
                    <div>
                      <label className="tactical-label mb-1.5 normal-case text-neutral-400">Name</label>
                      <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="tactical-input px-4 py-3 rounded-xl" />
                    </div>
                    <div>
                      <label className="tactical-label mb-1.5 normal-case text-neutral-400">Password</label>
                      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} className="tactical-input px-4 py-3 rounded-xl" required />
                    </div>
                  </div>
                  <div>
                    <label className="tactical-label mb-1.5 normal-case text-neutral-400">Cryptocurrency</label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(methodsData?.methods ?? []).map((method) => {
                        const selected = currencyId === method.id;
                        return (
                          <button
                            key={method.id}
                            type="button"
                            onClick={() => setCurrencyId(method.id)}
                            className={`checkout-coin ${selected ? 'is-selected' : ''}`}
                          >
                            <CurrencyIcon code={method.code} network={method.network} size={28} />
                            <span className="text-left min-w-0">
                              <span className="block text-neutral-100 truncate">{method.name}</span>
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
                  {error && <p className="text-sm text-red-400 checkout-shake">{error}</p>}
                  <button
                    type="submit"
                    disabled={checkout.isLoading || !methodsData?.checkoutAvailable || !currencyId}
                    className="checkout-submit"
                  >
                    {checkout.isLoading ? 'Creating invoice…' : 'Continue to payment'}
                  </button>
                  <p className="text-center text-sm text-neutral-500">
                    Already paid?{' '}
                    <Link to="/login" className="text-primary-400 hover:text-primary-300">Sign in</Link>
                  </p>
                </form>
              )}
            </section>
          </div>
        )}

        <div className="mt-6">
          <TelegramSupportLink />
        </div>
      </div>
    </div>
  );
}
