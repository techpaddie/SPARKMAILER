import { buildTrackingBaseUrl, buildUnsubscribeUrl, type UnsubscribeTokenPayload } from './email-headers.service';
import { env } from '../config';
import crypto from 'crypto';

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecodeToString(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

function hmacSha256Base64Url(payload: string): string {
  const sig = crypto.createHmac('sha256', env.JWT_SECRET).update(payload).digest();
  return sig.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export type TrackingLinks = {
  unsubscribeUrl: string;
  complaintUrl: string;
  openPixelUrl: string;
  wrapClick: (url: string) => string;
};

export function buildTrackingLinks(payload: Omit<UnsubscribeTokenPayload, 'i'>): TrackingLinks {
  const unsubscribeUrl = buildUnsubscribeUrl(payload);
  const parsed = new URL(unsubscribeUrl);
  const d = parsed.searchParams.get('d') || '';
  const s = parsed.searchParams.get('s') || '';
  const base = buildTrackingBaseUrl();
  const q = `d=${encodeURIComponent(d)}&s=${encodeURIComponent(s)}`;
  return {
    unsubscribeUrl,
    complaintUrl: `${base}/unsubscribe/complaint?${q}`,
    openPixelUrl: `${base}/track/open.gif?${q}`,
    wrapClick: (target: string) => {
      const u = base64UrlEncode(target);
      const h = hmacSha256Base64Url(u);
      return `${base}/track/click?${q}&u=${encodeURIComponent(u)}&h=${encodeURIComponent(h)}`;
    },
  };
}

export function verifyClickTarget(u: string, h: string): string | null {
  try {
    const expected = hmacSha256Base64Url(u);
    const a = Buffer.from(expected);
    const b = Buffer.from(h);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const url = base64UrlDecodeToString(u);
    if (!/^https?:\/\//i.test(url) || url.length > 2000) return null;
    return url;
  } catch {
    return null;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function applyNativeTracking(
  html: string,
  text: string | undefined,
  links: TrackingLinks
): { html: string; text: string | undefined } {
  const rewritten = html.replace(/href\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi, (match, quote: string, url: string) => {
    if (url.includes('/unsubscribe') || url.includes('/track/')) return match;
    return `href=${quote}${links.wrapClick(url)}${quote}`;
  });

  let trackedHtml = rewritten;
  if (!trackedHtml.includes(links.unsubscribeUrl)) {
    const footer = `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e5e5e5;font-size:12px;line-height:1.5;color:#737373;font-family:sans-serif"><a href="${escapeHtml(links.unsubscribeUrl)}" style="color:#525252">Unsubscribe</a> &nbsp;·&nbsp; <a href="${escapeHtml(links.complaintUrl)}" style="color:#525252">Report spam</a></div>`;
    if (/<\/body>/i.test(trackedHtml)) {
      trackedHtml = trackedHtml.replace(/<\/body>/i, `${footer}</body>`);
    } else {
      trackedHtml += footer;
    }
  }

  const pixel = `<img src="${escapeHtml(links.openPixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;overflow:hidden" />`;
  if (/<body[^>]*>/i.test(trackedHtml)) {
    trackedHtml = trackedHtml.replace(/<body[^>]*>/i, (open) => `${open}${pixel}`);
  } else {
    trackedHtml = pixel + trackedHtml;
  }

  const lines = [`Unsubscribe: ${links.unsubscribeUrl}`, `Report spam: ${links.complaintUrl}`];
  const nextText = text?.includes(links.unsubscribeUrl) ? text : [text?.trim(), ...lines].filter(Boolean).join('\n\n');

  return { html: trackedHtml, text: nextText || undefined };
}
