import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import Icon from '../components/Icon';
import { api } from '../services/api';
import { resolvePublicFeatures } from '../lib/planFeatures';
import TelegramSupportLink from '../components/TelegramSupportLink';
import { usePublicSupport } from '../hooks/usePublicSupport';

const TYPING_LINES = [
  '> smtp.rotate() // health-weighted',
  '> campaign.send({ listId, templateId })',
  '> tracking.subscribe("opens", "bounces")',
  'const license = await activate(key);',
  'await transporter.verify(); // connected',
];

const TYPING_SPEED_MS = 45;
const LINE_PAUSE_MS = 1800;
const CURSOR_BLINK_MS = 530;

function HackerTypingBackground() {
  const [lineIndex, setLineIndex] = useState(0);
  const [visibleLength, setVisibleLength] = useState(0);
  const [phase, setPhase] = useState<'typing' | 'hold' | 'deleting'>('typing');

  const currentLine = TYPING_LINES[lineIndex] ?? '';
  const displayText = currentLine.slice(0, visibleLength);

  useEffect(() => {
    if (phase === 'typing') {
      if (visibleLength < currentLine.length) {
        const t = setTimeout(() => setVisibleLength((n) => n + 1), TYPING_SPEED_MS);
        return () => clearTimeout(t);
      }
      const t = setTimeout(() => setPhase('hold'), LINE_PAUSE_MS);
      return () => clearTimeout(t);
    }
    if (phase === 'hold') {
      const t = setTimeout(() => setPhase('deleting'), LINE_PAUSE_MS);
      return () => clearTimeout(t);
    }
    if (phase === 'deleting') {
      if (visibleLength > 0) {
        const t = setTimeout(() => setVisibleLength((n) => n - 1), TYPING_SPEED_MS / 2);
        return () => clearTimeout(t);
      }
      setPhase('typing');
      setLineIndex((i) => (i + 1) % TYPING_LINES.length);
    }
  }, [phase, visibleLength, currentLine.length]);

  const [cursorOn, setCursorOn] = useState(true);
  useEffect(() => {
    const id = setInterval(() => setCursorOn((c) => !c), CURSOR_BLINK_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <div
      className="fixed inset-0 overflow-hidden pointer-events-none select-none z-0"
      aria-hidden
    >
      <div className="absolute inset-0 bg-gradient-to-b from-black via-black/95 to-black" />
      <div
        className="absolute left-4 sm:left-8 top-[18%] sm:top-[22%] font-mono text-xs sm:text-sm text-emerald-500/25 text-left max-w-[90vw] sm:max-w-md"
        style={{ fontFamily: 'JetBrains Mono, monospace' }}
      >
        <span className="text-emerald-600/20">$ </span>
        <span>{displayText}</span>
        <span
          className={`inline-block w-2 h-4 ml-0.5 align-middle bg-emerald-500/50 ${cursorOn ? 'opacity-100' : 'opacity-0'}`}
          style={{ transition: 'opacity 0.05s' }}
        />
      </div>
      <div
        className="absolute right-4 sm:right-8 bottom-[30%] sm:bottom-[34%] font-mono text-xs text-cyan-500/20 text-right max-w-[80vw] sm:max-w-sm"
        style={{ fontFamily: 'JetBrains Mono, monospace' }}
      >
        <div>$ queue.status</div>
        <div className="text-cyan-600/15">→ ready</div>
      </div>
    </div>
  );
}

const FEATURES = [
  {
    title: 'Campaigns',
    description: 'Create, schedule, and send bulk email campaigns with templates and lists.',
    icon: 'campaign',
  },
  {
    title: 'Leads & Lists',
    description: 'Import contacts from paste or file (CSV, Excel). Manage lists and segment your audience.',
    icon: 'groups',
  },
  {
    title: 'Templates',
    description: 'Design HTML or plain-text templates with a live preview across device mockups.',
    icon: 'description',
  },
  {
    title: 'SMTP Rotation',
    description: 'Add multiple SMTP servers. Health-based rotation keeps deliverability high.',
    icon: 'sync_alt',
  },
  {
    title: 'Tracking',
    description: 'Monitor sends, opens, bounces, and unsubscribes in one place.',
    icon: 'monitoring',
  },
  {
    title: 'Support',
    description: 'Submit tickets, attach screenshots, and track responses from your dashboard.',
    icon: 'support_agent',
  },
];

type PublicPlan = {
  code: string;
  name: string;
  priceUsd: number;
  billingLabel: string;
  highlighted: boolean;
  maxEmailsPerDay: number;
  durationDays: number;
  maxCampaignsPerDay?: number;
  features: { inboxIq: string; publicFeatures?: string[] };
  description: string | null;
};

const FALLBACK_PLANS: PublicPlan[] = [
  {
    code: 'POPULAR',
    name: 'Popular',
    priceUsd: 100,
    billingLabel: 'one-time',
    highlighted: false,
    maxEmailsPerDay: 2000,
    durationDays: 365,
    features: { inboxIq: 'standard' },
    description: null,
  },
  {
    code: 'PRO',
    name: 'Pro',
    priceUsd: 250,
    billingLabel: 'one-time',
    highlighted: true,
    maxEmailsPerDay: 5000,
    durationDays: 365,
    features: { inboxIq: 'full' },
    description: null,
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise',
    priceUsd: 500,
    billingLabel: '/ 12 months',
    highlighted: false,
    maxEmailsPerDay: 10000,
    durationDays: 365,
    features: { inboxIq: 'full' },
    description: null,
  },
];

export default function HomePage() {
  const { data: livePlans } = useQuery<PublicPlan[]>(['public-plans'], () => api.get('/plans').then((r) => r.data), {
    retry: 1,
  });
  const plans = livePlans && livePlans.length > 0 ? livePlans : FALLBACK_PLANS;
  const { data: support } = usePublicSupport();

  return (
    <div className="min-h-screen bg-transparent text-neutral-100 relative premium-page">
      <HackerTypingBackground />
      {/* Hero */}
      <header className="relative z-10 border-b border-white/[0.08] bg-grid-subtle bg-grid">
        <div className="max-w-6xl mx-auto px-6 py-16 sm:py-24">
          <div className="text-center max-w-3xl mx-auto">
            <Link to="/" className="inline-block mb-6 animate-fade-in">
              <img src="/logo.png" alt="SparkMailer" className="h-12 w-auto object-contain mx-auto drop-shadow-[0_0_24px_rgba(16,185,129,0.25)]" />
            </Link>
            <h1 className="font-heading text-4xl sm:text-5xl font-bold tracking-tight text-neutral-50 animate-fade-in">
              Bulk Email Marketing Software
            </h1>
            <p className="mt-4 text-lg text-neutral-400 font-sans">
              Send campaigns, manage leads, rotate SMTP servers, and track delivery—all in one place.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <Link
                to="/activate"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary-500 text-white font-semibold hover:bg-primary-600 hover:-translate-y-0.5 transition-all shadow-tactical-glow"
              >
                Activate license
              </Link>
              <Link
                to="/login"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl border border-white/20 text-neutral-200 hover:bg-white/[0.06] hover:-translate-y-0.5 transition-all font-medium"
              >
                Sign in
              </Link>
            </div>
          </div>
        </div>
      </header>

      {/* Features */}
      <section className="relative z-10 border-b border-white/[0.08] py-16 sm:py-20">
        <div className="max-w-6xl mx-auto px-6">
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-center text-neutral-100 tracking-tight mb-2">
            Everything you need to send at scale
          </h2>
          <p className="text-center text-neutral-500 font-sans mb-12 max-w-xl mx-auto">
            Campaigns, lists, templates, SMTP rotation, tracking, and support—built into one software.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {FEATURES.map((f) => (
              <div
                key={f.title}
                className="tactical-card rounded-2xl p-6 border-t-2 border-t-primary-500/30 hover:-translate-y-1"
              >
                <div className="w-10 h-10 rounded-lg bg-primary-500/20 flex items-center justify-center mb-4">
                  <Icon name={f.icon} size={22} className="text-primary-400" />
                </div>
                <h3 className="font-heading font-semibold text-lg text-neutral-100 tracking-tight">{f.title}</h3>
                <p className="mt-2 text-sm text-neutral-400 font-sans leading-relaxed">{f.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section className="relative z-10 py-16 sm:py-20">
        <div className="max-w-6xl mx-auto px-6">
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-center text-neutral-100 tracking-tight mb-2">
            Simple, one-time pricing
          </h2>
          <p className="text-center text-neutral-500 font-sans mb-12 max-w-xl mx-auto">
            Choose a plan. Pay with crypto. Start sending.
          </p>
          <div className="grid md:grid-cols-3 gap-6 lg:gap-8">
            {plans.map((plan) => {
              const features = resolvePublicFeatures(plan.features, {
                maxEmailsPerDay: plan.maxEmailsPerDay,
                maxCampaignsPerDay: plan.maxCampaignsPerDay ?? 0,
                durationDays: plan.durationDays,
                inboxIq: plan.features.inboxIq,
              });
              return (
              <div
                key={plan.code}
                className={`tactical-card rounded-2xl p-6 sm:p-8 flex flex-col hover:-translate-y-1 ${
                  plan.highlighted
                    ? 'border-2 border-primary-500/50 ring-2 ring-primary-500/20 relative'
                    : 'border-t-2 border-t-primary-500/30'
                }`}
              >
                {plan.highlighted && (
                  <span className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-xs font-semibold bg-primary-500/20 text-primary-400 border border-primary-500/30">
                    Recommended
                  </span>
                )}
                <h3 className="font-heading font-semibold text-xl text-neutral-100 tracking-tight">{plan.name} Plan</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-3xl font-bold text-neutral-50">${plan.priceUsd}</span>
                  <span className="text-neutral-500 font-sans text-sm">
                    {plan.billingLabel}
                  </span>
                </div>
                <ul className="mt-6 space-y-3 flex-1">
                  {features.map((item) => (
                    <li key={item} className="flex items-start gap-2 text-sm text-neutral-300 font-sans">
                      <Icon name="check_circle" size={18} className="text-primary-500/80 shrink-0 mt-0.5" />
                      {item}
                    </li>
                  ))}
                </ul>
                <Link
                  to={`/checkout/${plan.code.toLowerCase()}`}
                  className={`mt-8 block text-center py-3 px-4 rounded-xl font-semibold transition-all hover:-translate-y-0.5 ${
                    plan.highlighted
                      ? 'bg-primary-500 text-white hover:bg-primary-600 shadow-tactical-glow'
                      : 'border border-white/20 text-neutral-200 hover:bg-white/[0.06]'
                  }`}
                >
                  Get {plan.name}
                </Link>
              </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Footer CTA */}
      <footer className="relative z-10 border-t border-white/[0.08] py-12">
        <div className="max-w-6xl mx-auto px-6 text-center">
          <p className="text-neutral-500 font-sans text-sm">
            <Link to="/contact" className="text-primary-400 hover:text-primary-300 font-medium">
              Contact
            </Link>
            {' · '}
            <Link to="/login" className="text-primary-400 hover:text-primary-300 font-medium">
              Sign in
            </Link>
            {' · '}
            <Link to="/activate" className="text-primary-400 hover:text-primary-300 font-medium">
              Activate license
            </Link>
            {' · '}
            <Link to="/status" className="text-primary-400 hover:text-primary-300 font-medium">
              Status
            </Link>
            {support?.telegramSupportUrl ? (
              <>
                {' · '}
                <TelegramSupportLink variant="inline" />
              </>
            ) : null}
          </p>
        </div>
      </footer>
    </div>
  );
}
