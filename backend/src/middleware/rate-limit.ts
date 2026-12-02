import jwt from 'jsonwebtoken';
import rateLimit, { type Options } from 'express-rate-limit';
import type { Request } from 'express';
import { env } from '../config';

/**
 * Live campaign screens poll several endpoints about four times a second.
 * Limits sit above that, and OPTIONS preflights are not counted.
 */

const base = {
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => req.method === 'OPTIONS' || req.method === 'HEAD',
} satisfies Partial<Options>;

function callerKey(req: Request): string {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(header.slice('Bearer '.length), env.JWT_SECRET) as { userId?: string };
      if (decoded.userId) return `user:${decoded.userId}`;
    } catch {
      // Expired or forged tokens share the network bucket so the key cannot be rotated.
    }
  }
  return req.ip || 'unknown';
}

function identityKey(req: Request): string {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return `${req.ip || 'unknown'}:${email}`;
}

/** Shared ceiling for one network across every signed-in account. */
export const apiLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  max: 15000,
  message: { error: 'Too many requests from this network. Please wait a few minutes and try again.' },
});

/** Per signed-in session. Unsigned calls fall back to the client address. */
export const accountLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  max: 10000,
  keyGenerator: callerKey,
  message: { error: 'Too many requests for this session. Please wait a few minutes and try again.' },
});

/** Caps create, update, and delete calls without counting the read polls. */
export const writeLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: callerKey,
  skip: (req) => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS',
  message: { error: 'Too many changes in a short time. Please wait a minute and try again.' },
});

/** Stops password guessing from one network across many accounts. */
export const authIpLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many sign-in attempts from this network. Please wait about 15 minutes and try again.' },
});

/** Stops repeated attempts against one email address. */
export const authIdentityLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  max: 8,
  keyGenerator: identityKey,
  message: { error: 'Too many sign-in attempts for this account. Please wait about 15 minutes and try again.' },
});

export const refreshLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => {
    const token = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
    const signature = token.split('.')[2];
    return signature || req.ip || 'unknown';
  },
  message: { error: 'Too many session renewals. Please sign in again in a few minutes.' },
});

/** Opens, clicks, and unsubscribes stay off the signed-in API budget. */
export const recipientLimiter = rateLimit({
  ...base,
  windowMs: 10 * 60 * 1000,
  max: 10000,
  message: { error: 'Too many tracking requests. Please try again shortly.' },
});
