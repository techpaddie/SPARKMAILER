import { useEffect } from 'react';
import { useAuthStore } from '../context/authStore';
import { api, refreshStoredAccessToken } from '../services/api';
import { endExpiredSession, jwtExpiryMs } from '../utils/session';

const CHECK_MS = 15_000;
const RENEW_BEFORE_MS = 60_000;

/**
 * Signs the user out when the refresh token expires, and renews the access
 * token shortly before it expires. An impersonation session has no refresh
 * token, so it ends when that access token expires.
 */
export default function SessionGuard() {
  const hasHydrated = useAuthStore((s) => s._hasHydrated);
  const userAccess = useAuthStore((s) => s.userAuth?.accessToken ?? null);
  const userRefresh = useAuthStore((s) => s.userAuth?.refreshToken ?? null);
  const adminAccess = useAuthStore((s) => s.adminAuth?.accessToken ?? null);
  const adminRefresh = useAuthStore((s) => s.adminAuth?.refreshToken ?? null);

  useEffect(() => {
    if (!hasHydrated) return;
    let cancelled = false;
    let checking = false;

    const enforce = async (scope: 'user' | 'admin', accessToken: string | null, refreshToken: string | null) => {
      if (!accessToken) return;
      const now = Date.now();
      const refreshExpiry = refreshToken ? jwtExpiryMs(refreshToken) : null;
      if (refreshToken) {
        if (refreshExpiry == null || refreshExpiry <= now) {
          endExpiredSession(scope);
          return;
        }
        const accessExpiry = jwtExpiryMs(accessToken);
        if (accessExpiry != null && accessExpiry - now <= RENEW_BEFORE_MS) {
          const renewed = await refreshStoredAccessToken(scope);
          if (cancelled) return;
          if (!renewed) endExpiredSession(scope);
        }
        return;
      }
      const accessExpiry = jwtExpiryMs(accessToken);
      if (accessExpiry == null || accessExpiry <= now) endExpiredSession(scope);
    };

    const check = async () => {
      if (cancelled || checking) return;
      checking = true;
      try {
        const state = useAuthStore.getState();
        await enforce('user', state.userAuth?.accessToken ?? null, state.userAuth?.refreshToken ?? null);
        if (cancelled) return;
        await enforce('admin', state.adminAuth?.accessToken ?? null, state.adminAuth?.refreshToken ?? null);
      } finally {
        checking = false;
      }
    };

    void check();
    const id = window.setInterval(() => void check(), CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [hasHydrated, userAccess, userRefresh, adminAccess, adminRefresh]);

  useEffect(() => {
    if (!hasHydrated || !userAccess) return;
    void api.post('/auth/sso').catch(() => undefined);
  }, [hasHydrated, userAccess]);

  return null;
}
