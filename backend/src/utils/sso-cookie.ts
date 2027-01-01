import type { CookieOptions, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config';

export const SSO_COOKIE = 'sparkmailer_sso';

function cookieDomain(): string | undefined {
  const explicit = (env.SSO_COOKIE_DOMAIN || '').trim();
  if (explicit) return explicit;
  try {
    const host = new URL(env.PUBLIC_BASE_URL || '').hostname.replace(/^www\./, '');
    if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return undefined;
    const parts = host.split('.');
    return parts.length >= 2 ? `.${parts.slice(-2).join('.')}` : undefined;
  } catch {
    return undefined;
  }
}

function baseCookie(): CookieOptions {
  const domain = cookieDomain();
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    ...(domain ? { domain } : {}),
  };
}

function refreshMs(): number {
  const raw = env.JWT_REFRESH_EXPIRY.trim();
  const m = raw.match(/^(\d+)([smhd])$/i);
  if (!m) return 7 * 24 * 3600_000;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 's') return n * 1000;
  if (unit === 'm') return n * 60_000;
  if (unit === 'h') return n * 3600_000;
  return n * 24 * 3600_000;
}

export function issueSsoToken(userId: string): string {
  return jwt.sign({ userId, type: 'sso' }, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRY,
  } as jwt.SignOptions);
}

export function readSsoToken(token: string | undefined): { userId: string } | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET) as { userId?: string; type?: string };
    if (decoded.type !== 'sso' || !decoded.userId) return null;
    return { userId: decoded.userId };
  } catch {
    return null;
  }
}

export function setSsoCookie(res: Response, userId: string) {
  res.cookie(SSO_COOKIE, issueSsoToken(userId), { ...baseCookie(), maxAge: refreshMs() });
}

export function clearSsoCookie(res: Response) {
  res.clearCookie(SSO_COOKIE, baseCookie());
}
