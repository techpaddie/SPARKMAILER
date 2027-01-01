import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '../context/authStore';
import { endExpiredSession } from '../utils/session';

export const apiBaseURL = import.meta.env.VITE_API_URL ?? '/api';

export const api = axios.create({
  baseURL: apiBaseURL,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

export async function clearSsoCookie() {
  try {
    await api.post('/auth/logout');
  } catch {
    // Cookie clearing is best-effort; local tokens are still dropped.
  }
}

function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  const isAdmin = window.location.pathname.startsWith('/admin');
  const state = useAuthStore.getState();
  const slice = isAdmin ? state.adminAuth : state.userAuth;
  return slice?.accessToken ?? null;
}

const refreshPromises = new Map<'user' | 'admin', Promise<string | null>>();

export function refreshStoredAccessToken(scope: 'user' | 'admin'): Promise<string | null> {
  const existing = refreshPromises.get(scope);
  if (existing) return existing;
  const promise = (async () => {
    const state = useAuthStore.getState();
    const slice = scope === 'admin' ? state.adminAuth : state.userAuth;
    const refreshToken = slice?.refreshToken ?? null;
    if (!refreshToken) return null;
    try {
      const { data } = await axios.post<{ accessToken: string }>(
        `${apiBaseURL}/auth/refresh`,
        { refreshToken },
        { headers: { 'Content-Type': 'application/json' }, withCredentials: true }
      );
      useAuthStore.getState().setAccessToken(scope, data.accessToken);
      return data.accessToken;
    } catch {
      return null;
    }
  })().finally(() => {
    refreshPromises.delete(scope);
  });
  refreshPromises.set(scope, promise);
  return promise;
}

function refreshAccessToken(): Promise<string | null> {
  const isAdmin = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
  return refreshStoredAccessToken(isAdmin ? 'admin' : 'user');
}

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (r) => r,
  async (err: AxiosError) => {
    const original = err.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const requestUrl = String(original?.url ?? '');
    const isAuthRequest =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/admin/login') ||
      requestUrl.includes('/auth/activate') ||
      requestUrl.includes('/auth/refresh');

    if (err.response?.status === 401 && !isAuthRequest) {
      if (original && !original._retry) {
        original._retry = true;
        const newToken = await refreshAccessToken();
        if (newToken) {
          original.headers = original.headers ?? {};
          original.headers.Authorization = `Bearer ${newToken}`;
          return api(original);
        }
      }
      const isAdminPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
      endExpiredSession(isAdminPath ? 'admin' : 'user');
    }
    return Promise.reject(err);
  }
);

function messageFromErrorBody(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as { formErrors?: unknown; fieldErrors?: unknown };
  if (Array.isArray(record.formErrors)) {
    const first = record.formErrors.find((item) => typeof item === 'string' && item.trim());
    if (typeof first === 'string') return first;
  }
  if (record.fieldErrors && typeof record.fieldErrors === 'object') {
    for (const [field, value] of Object.entries(record.fieldErrors as Record<string, unknown>)) {
      const list = Array.isArray(value) ? value : [value];
      const text = list.find((item) => typeof item === 'string' && item.trim());
      if (typeof text === 'string') return `${field}: ${text}`;
    }
  }
  return null;
}

/** Always a string. Network failures and HTML error pages used to fall through to a generic label. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (!response) {
    return 'Could not reach the server. Check your connection and try again.';
  }
  const data = response.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
    const text = messageFromErrorBody((data as { error: unknown }).error);
    if (text) return text;
  }
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (trimmed && !trimmed.startsWith('<')) return trimmed.slice(0, 300);
  }
  if (response.status === 404) {
    return `${fallback} (HTTP 404). The billing API route was not found on the server. Deploy or restart the latest backend and try again.`;
  }
  if (response.status) return `${fallback} (HTTP ${response.status})`;
  return fallback;
}
