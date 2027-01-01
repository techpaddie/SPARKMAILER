import { useAuthStore } from '../context/authStore';

const SESSION_EXPIRED_KEY = 'sparkmailer-session-expired';

/** Read a JWT exp claim. Returns milliseconds since epoch, or null when the token has none. */
export function jwtExpiryMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const normalized = padded.padEnd(Math.ceil(padded.length / 4) * 4, '=');
    const decoded = JSON.parse(atob(normalized)) as { exp?: unknown };
    return typeof decoded.exp === 'number' ? decoded.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function consumeSessionExpiredNotice(): boolean {
  if (typeof window === 'undefined') return false;
  const expired = sessionStorage.getItem(SESSION_EXPIRED_KEY) === '1';
  if (expired) sessionStorage.removeItem(SESSION_EXPIRED_KEY);
  return expired;
}

/** Drop the expired portal session and send that portal back to its sign-in page. */
export function endExpiredSession(scope: 'user' | 'admin') {
  const path = window.location.pathname;
  const onAdmin = path.startsWith('/admin');
  const activeScope = onAdmin ? 'admin' : 'user';
  if (scope === 'user') {
    void import('../services/api').then(({ clearSsoCookie }) => clearSsoCookie());
  }
  useAuthStore.getState().logout(scope);
  if (scope !== activeScope) return;
  const loginPath = scope === 'admin' ? '/admin/login' : '/login';
  if (path === loginPath) return;
  sessionStorage.setItem(SESSION_EXPIRED_KEY, '1');
  window.location.assign(loginPath);
}
