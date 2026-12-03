import crypto from 'crypto';
import { env } from '../config';

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecodeToString(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

function hmacSha256Base64Url(payloadB64: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  return base64UrlEncode(sig);
}

function safeHeaderValue(v: string): string {
  // Prevent header injection: strip CR/LF and NULL.
  return v.replace(/[\r\n\0]+/g, ' ').trim();
}

function bareAddress(value: string): string {
  const cleaned = safeHeaderValue(value);
  const wrapped = cleaned.match(/<([^>]+)>/);
  return (wrapped?.[1] ?? cleaned).trim();
}

/** Keep the person's name. Drop bulk labels such as [MASSMAIL] and wrapping quotes. */
export function cleanDisplayName(name: string): string {
  let value = safeHeaderValue(name).replace(/[\u200B-\u200D\uFEFF]/g, '');
  let previous = '';
  while (value && value !== previous) {
    previous = value;
    value = value.replace(/\s+/g, ' ').trim();
    value = value.replace(/^["']+|["']+$/g, '').trim();
    value = value.replace(/\[\s*massmail\s*\]/gi, ' ').trim();
    value = value.replace(/^(?:\s*\[[^\]@]{1,40}\]\s*)+/, '').trim();
  }
  return value.replace(/\s+/g, ' ').trim();
}

/** Display names are passed as a structured address so the mailer can encode them. */
export function mailboxFrom(address: string, name?: string | null): string | { name: string; address: string } {
  const bare = bareAddress(address);
  const display = name ? cleanDisplayName(name) : '';
  if (!display) return bare;
  return { name: display, address: bare };
}

export function mailboxAddressOf(from: string | { name: string; address: string }): string {
  return typeof from === 'string' ? from : from.address;
}

function singleReplyAddress(value: string | null | undefined, fallback: string): string {
  const candidate = bareAddress(value || '');
  if (candidate.includes('@') && !/[\s,;]/.test(candidate)) return candidate;
  return fallback;
}

/** Strip control characters so a subject cannot inject extra headers. */
export function sanitizeMailSubject(subject: string): string {
  return safeHeaderValue(subject).replace(/\s+/g, ' ').slice(0, 998);
}

function feedbackField(value: string): string {
  return value.replace(/[:\s]+/g, '-').slice(0, 64);
}

/** Transactional mail: not a list, so it must not carry bulk-list markers. */
export function transactionalHeaders(): Record<string, string> {
  return {
    'Auto-Submitted': 'auto-generated',
    'X-Auto-Response-Suppress': 'All',
  };
}

function emailDomain(addr: string): string {
  const at = addr.lastIndexOf('@');
  return at >= 0 ? addr.slice(at + 1).trim().toLowerCase() : 'localhost';
}

export type UnsubscribeTokenPayload = {
  u: string; // userId
  e?: string; // recipient email (optional; prefer recipientId to avoid exposing email in URL)
  c?: string; // campaignId
  r?: string; // recipientId
  i: number; // issuedAt (unix seconds)
};

export function buildPublicBaseUrl(): string {
  const fromEnv = env.PUBLIC_BASE_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/g, '');

  return `http://localhost:${env.PORT}`;
}

/** Origin that serves /unsubscribe and /track. Falls back to the public site URL. */
export function buildTrackingBaseUrl(): string {
  const tracking = env.TRACKING_BASE_URL?.trim();
  if (tracking) return tracking.replace(/\/+$/g, '');
  return buildPublicBaseUrl();
}

export function buildUnsubscribeUrl(payload: Omit<UnsubscribeTokenPayload, 'i'>): string {
  if (!payload.u || (!payload.e && !payload.r)) {
    throw new Error('Unsubscribe token payload must include userId and either email or recipientId');
  }
  const full: UnsubscribeTokenPayload = { ...payload, i: Math.floor(Date.now() / 1000) };
  const payloadB64 = base64UrlEncode(JSON.stringify(full));
  const sig = hmacSha256Base64Url(payloadB64, env.JWT_SECRET);
  const base = buildTrackingBaseUrl();
  return `${base}/unsubscribe?d=${encodeURIComponent(payloadB64)}&s=${encodeURIComponent(sig)}`;
}

export function verifyUnsubscribeToken(d: string, s: string): UnsubscribeTokenPayload | null {
  try {
    const expected = hmacSha256Base64Url(d, env.JWT_SECRET);
    const a = Buffer.from(expected);
    const b = Buffer.from(s);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const json = base64UrlDecodeToString(d);
    const parsed = JSON.parse(json) as UnsubscribeTokenPayload;
    if (!parsed?.u || !parsed?.i) return null;
    if (!parsed.e && !parsed.r) return null;
    return parsed;
  } catch {
    return null;
  }
}

export type ProtectiveHeadersInput = {
  userId: string;
  campaignId?: string;
  recipientId?: string;
  recipientEmail: string;
  fromEmail: string;
  fromName?: string | null;
  replyTo?: string | null;
};

export type ProtectiveHeadersOutput = {
  from: string | { name: string; address: string };
  replyTo: string;
  messageId: string;
  date: Date;
  headers: Record<string, string>;
  unsubscribeUrl: string;
};

export function buildProtectiveHeaders(input: ProtectiveHeadersInput): ProtectiveHeadersOutput {
  const from = mailboxFrom(input.fromEmail, input.fromName);
  const fromDomain = emailDomain(mailboxAddressOf(from));
  const messageId = `<${crypto.randomUUID()}@${fromDomain}>`;
  const replyTo = singleReplyAddress(input.replyTo, mailboxAddressOf(from));
  const date = new Date();

  const unsubscribeUrl = buildUnsubscribeUrl({
    u: input.userId,
    e: input.recipientId ? undefined : input.recipientEmail,
    c: input.campaignId,
    r: input.recipientId,
  });

  // Message-ID, Date, and MIME-Version are set by the mailer from the dedicated
  // fields. Repeating them here produces duplicate headers, which filters treat as malformed.
  const headers: Record<string, string> = {
    'X-Auto-Response-Suppress': 'All',
  };

  if (input.campaignId) {
    const listDomain = fromDomain.replace(/[^a-z0-9.-]/g, '') || 'localhost';
    headers['List-ID'] = `<mail.${listDomain}>`;
    // Gmail aggregates on colon-separated fields. The last field is the stable sender id.
    headers['Feedback-ID'] = [
      feedbackField(input.campaignId),
      feedbackField(input.userId),
      'campaign',
      feedbackField(fromDomain),
    ].join(':');
    // HTTPS only. A mailto target is omitted because this app does not receive mail.
    headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  return {
    from,
    replyTo,
    messageId,
    date,
    headers,
    unsubscribeUrl,
  };
}

