import { getRedis } from '../utils/redis';

const CACHE_TTL_SECONDS = 60;
const FALLBACK_RATES: Record<string, number> = {
  bitcoin: 95000,
  ethereum: 3500,
  tether: 1,
  litecoin: 100,
};

function cacheKey(id: string) {
  return `crypto:usd:${id}`;
}

async function fetchCoingeckoRates(ids: string[]): Promise<Record<string, number>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return {};
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(unique.join(','))}&vs_currencies=usd`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Price API returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as Record<string, { usd?: number }>;
  const rates: Record<string, number> = {};
  for (const id of unique) {
    const usd = data[id]?.usd;
    if (typeof usd === 'number' && usd > 0) rates[id] = usd;
  }
  return rates;
}

export async function getUsdRate(coingeckoId: string | null | undefined, fallbackCode: string): Promise<number> {
  const id = (coingeckoId || fallbackCode).trim().toLowerCase();
  if (!id) throw new Error('No price source configured for this currency');

  try {
    const cached = await getRedis().get(cacheKey(id));
    if (cached) {
      const n = Number(cached);
      if (Number.isFinite(n) && n > 0) return n;
    }
  } catch {
    // Redis is optional for checkout; fall through to live fetch.
  }

  try {
    const rates = await fetchCoingeckoRates([id]);
    const live = rates[id];
    if (live && live > 0) {
      try {
        await getRedis().set(cacheKey(id), String(live), 'EX', CACHE_TTL_SECONDS);
      } catch {
        // Ignore cache write failures.
      }
      return live;
    }
  } catch (err) {
    console.error('[billing] price fetch failed', err);
  }

  const fallback = FALLBACK_RATES[id];
  if (fallback) return fallback;
  throw new Error('Could not load a USD exchange rate for this cryptocurrency');
}

export function usdToCryptoAmount(priceUsd: number, rateUsd: number, decimals: number): string {
  if (!(rateUsd > 0)) throw new Error('Invalid exchange rate');
  const raw = priceUsd / rateUsd;
  return raw.toFixed(Math.min(Math.max(decimals, 0), 18));
}

export function addUniqueDust(amount: string, decimals: number, dustUnits: number): string {
  const scale = 10 ** Math.min(Math.max(decimals, 0), 12);
  const base = Math.round(Number(amount) * scale);
  const next = (base + Math.max(1, dustUnits)) / scale;
  return next.toFixed(Math.min(Math.max(decimals, 0), 12));
}

export function toSmallestUnits(amount: string, decimals: number): bigint {
  const [wholeRaw, fracRaw = ''] = amount.trim().split('.');
  const whole = wholeRaw.replace(/[^\d-]/g, '') || '0';
  const frac = (fracRaw + '0'.repeat(decimals)).slice(0, decimals);
  const sign = whole.startsWith('-') ? -1n : 1n;
  const digits = `${whole.replace('-', '')}${frac}`.replace(/^0+(?=\d)/, '') || '0';
  return sign * BigInt(digits);
}
