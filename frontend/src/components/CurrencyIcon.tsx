type CurrencyIconProps = {
  code: string;
  network?: string;
  size?: number;
  className?: string;
};

const STYLES: Record<string, { bg: string; fg: string; label: string }> = {
  BTC: { bg: '#f7931a', fg: '#fff', label: '₿' },
  ETH: { bg: '#627eea', fg: '#fff', label: 'Ξ' },
  USDT: { bg: '#26a17b', fg: '#fff', label: '₮' },
  LTC: { bg: '#345d9d', fg: '#fff', label: 'Ł' },
  TRX: { bg: '#ef0027', fg: '#fff', label: 'T' },
  BNB: { bg: '#f3ba2f', fg: '#111', label: 'B' },
  USDC: { bg: '#2775ca', fg: '#fff', label: '$' },
};

export default function CurrencyIcon({ code, network, size = 28, className = '' }: CurrencyIconProps) {
  const key = code.trim().toUpperCase();
  const style = STYLES[key] ?? { bg: '#262626', fg: '#e5e5e5', label: key.slice(0, 1) || '?' };
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full font-semibold shadow-tactical-glow ${className}`}
      style={{ width: size, height: size, background: style.bg, color: style.fg, fontSize: Math.max(12, size * 0.46) }}
      title={network ? `${key} · ${network}` : key}
      aria-hidden
    >
      {style.label}
    </span>
  );
}
