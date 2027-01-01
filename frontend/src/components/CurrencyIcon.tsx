import { useEffect, useState } from 'react';

type CurrencyIconProps = {
  code: string;
  network?: string;
  size?: number;
  className?: string;
};

const ICON_ALIASES: Record<string, string> = {
  BTC: 'btc',
  ETH: 'eth',
  USDT: 'usdt',
  USDC: 'usdc',
  LTC: 'ltc',
  TRX: 'trx',
  BNB: 'bnb',
  SOL: 'sol',
  XRP: 'xrp',
  DOGE: 'doge',
  MATIC: 'matic',
  POL: 'matic',
  DAI: 'dai',
  ADA: 'ada',
  DOT: 'dot',
  AVAX: 'avax',
};

const NETWORK_ICONS: Record<string, string> = {
  BTC: 'btc',
  ETH: 'eth',
  ERC20: 'eth',
  ERC: 'eth',
  LTC: 'ltc',
  TRX: 'trx',
  TRC20: 'trx',
  TRC: 'trx',
  BNB: 'bnb',
  BEP20: 'bnb',
  BSC: 'bnb',
  SOL: 'sol',
  MATIC: 'matic',
  POLYGON: 'matic',
  AVAX: 'avax',
};

function iconFile(code: string): string {
  const key = code.trim().toUpperCase();
  return ICON_ALIASES[key] ?? key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function networkFile(network?: string): string | null {
  if (!network) return null;
  return NETWORK_ICONS[network.trim().toUpperCase()] ?? null;
}

export default function CurrencyIcon({ code, network, size = 28, className = '' }: CurrencyIconProps) {
  const coin = iconFile(code);
  const chain = networkFile(network);
  const showBadge = Boolean(chain && chain !== coin);
  const preferredSrc = `/crypto/${coin || 'generic'}.svg`;
  const [coinSrc, setCoinSrc] = useState(preferredSrc);
  const badgeSize = Math.max(10, Math.round(size * 0.42));
  const title = network ? `${code.trim().toUpperCase()} · ${network}` : code.trim().toUpperCase();

  useEffect(() => {
    setCoinSrc(preferredSrc);
  }, [preferredSrc]);

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      title={title}
    >
      <img
        src={coinSrc}
        alt=""
        width={size}
        height={size}
        className="rounded-full object-contain"
        style={{ width: size, height: size }}
        onError={() => {
          if (coinSrc !== '/crypto/generic.svg') setCoinSrc('/crypto/generic.svg');
        }}
      />
      {showBadge && chain && (
        <img
          src={`/crypto/${chain}.svg`}
          alt=""
          width={badgeSize}
          height={badgeSize}
          className="absolute -bottom-0.5 -right-0.5 rounded-full object-contain ring-2 ring-black"
          style={{ width: badgeSize, height: badgeSize }}
        />
      )}
    </span>
  );
}
