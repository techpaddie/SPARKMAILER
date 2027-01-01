const TELEGRAM_HOSTS = new Set(['t.me', 'telegram.me', 'www.t.me', 'www.telegram.me']);
const HANDLE_RE = /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/;
const INVITE_RE = /^(\+|joinchat\/)[a-zA-Z0-9_-]+$/i;

export const DEFAULT_TELEGRAM_SUPPORT_URL = 'https://t.me/xann3k';
export const APP_SETTINGS_ID = 'singleton-app-settings';

export function normalizeTelegramSupportUrl(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let value = trimmed;
  if (value.startsWith('@')) value = value.slice(1);

  if (/^https?:\/\//i.test(value) || value.toLowerCase().startsWith('t.me/') || value.toLowerCase().startsWith('telegram.me/')) {
    const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    let parsed: URL;
    try {
      parsed = new URL(withProtocol);
    } catch {
      return null;
    }
    if (!TELEGRAM_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const path = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!path) return null;
    if (!HANDLE_RE.test(path) && !INVITE_RE.test(path)) return null;
    return `https://t.me/${path}`;
  }

  if (!HANDLE_RE.test(value)) return null;
  return `https://t.me/${value}`;
}

export function telegramHandleFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const path = new URL(url).pathname.replace(/^\/+|\/+$/g, '');
    return path || null;
  } catch {
    return null;
  }
}
