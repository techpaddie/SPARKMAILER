import { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { verifyUnsubscribeToken } from '../../services/email-headers.service';
import { publishCampaignTouch } from '../../realtime/publisher';

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function htmlPage(title: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title}</title><style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0b0c;color:#e5e5e5;margin:0;padding:32px}a{color:#7dd3fc} .card{max-width:720px;margin:0 auto;background:#141416;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:22px} .muted{color:#a3a3a3;font-size:14px}</style></head><body><div class="card"><h1 style="margin:0 0 10px;font-size:20px">${title}</h1><div class="muted">${body}</div></div></body></html>`;
}

async function resolveRecipient(d: string, s: string) {
  const payload = verifyUnsubscribeToken(d, s);
  if (!payload) return null;

  let email = payload.e;
  let campaignId = payload.c;
  let recipientId: string | undefined;

  if (payload.r) {
    const recipient = await prisma.campaignRecipient.findUnique({
      where: { id: payload.r },
      include: { contact: true, campaign: true },
    });
    if (recipient && recipient.campaign.userId === payload.u) {
      email = recipient.contact.email;
      campaignId = campaignId || recipient.campaignId;
      recipientId = recipient.id;
    }
  }

  if (!email) return null;
  return { userId: payload.u, email, campaignId, recipientId };
}

async function applySuppression(
  userId: string,
  email: string,
  reason: 'unsubscribe' | 'spam',
  campaignId?: string,
  recipientId?: string,
  source = 'list-unsubscribe'
) {
  const domain = email.split('@')[1]?.toLowerCase();
  await prisma.suppressionList.upsert({
    where: { userId_email: { userId, email } },
    create: { userId, email, reason, domain },
    update: { reason, domain },
  });

  if (campaignId) {
    const eventType = reason === 'spam' ? 'SPAM' : 'UNSUBSCRIBED';
    const existing = await prisma.emailEvent.findFirst({
      where: {
        campaignId,
        email,
        eventType,
        ...(recipientId ? { recipientId } : {}),
      },
      select: { id: true },
    });
    if (!existing) {
      await prisma.emailEvent.create({
        data: {
          campaignId,
          recipientId,
          email,
          domain,
          eventType,
          metadata: { source: 'native', stage: source },
        },
      });
    }
    publishCampaignTouch(userId, campaignId);
  }
}

function confirmForm(label: string, d: string, s: string) {
  return `<form method="post" action=""><input type="hidden" name="d" value="${escapeHtml(d)}"/><input type="hidden" name="s" value="${escapeHtml(s)}"/><input type="hidden" name="confirm" value="1"/><button type="submit" style="margin-top:16px;background:#e5e5e5;color:#111;border:0;border-radius:8px;padding:10px 16px;font:inherit;cursor:pointer">${label}</button></form>`;
}

export async function unsubscribeGet(req: Request, res: Response) {
  const d = String(req.query.d || '');
  const s = String(req.query.s || '');
  const resolved = await resolveRecipient(d, s);
  if (!resolved) {
    res.status(400).type('html').send(htmlPage('Invalid unsubscribe link', 'This link is invalid or has been modified.'));
    return;
  }

  res
    .status(200)
    .type('html')
    .send(
      htmlPage(
        'Confirm unsubscribe',
        `<p>Stop mail from this sender to <strong>${escapeHtml(resolved.email)}</strong>?</p>${confirmForm('Unsubscribe', d, s)}`
      )
    );
}

export async function complaintGet(req: Request, res: Response) {
  const d = String(req.query.d || '');
  const s = String(req.query.s || '');
  const resolved = await resolveRecipient(d, s);
  if (!resolved) {
    res.status(400).type('html').send(htmlPage('Invalid report link', 'This link is invalid or has been modified.'));
    return;
  }

  res
    .status(200)
    .type('html')
    .send(
      htmlPage(
        'Report this email',
        `<p>Stop mail from this sender to <strong>${escapeHtml(resolved.email)}</strong> and record a complaint?</p>${confirmForm('Report and unsubscribe', d, s)}`
      )
    );
}

export async function complaintPost(req: Request, res: Response) {
  const d = String(req.query.d || req.body?.d || '');
  const s = String(req.query.s || req.body?.s || '');
  const resolved = await resolveRecipient(d, s);
  if (!resolved) {
    res.status(400).type('html').send(htmlPage('Invalid report link', 'This link is invalid or has been modified.'));
    return;
  }

  await applySuppression(resolved.userId, resolved.email, 'spam', resolved.campaignId, resolved.recipientId, 'complaint');
  res
    .status(200)
    .type('html')
    .send(htmlPage('Report recorded', `We’ve recorded a complaint for <strong>${escapeHtml(resolved.email)}</strong> and will not email that address again.`));
}

// RFC 8058: List-Unsubscribe-Post: List-Unsubscribe=One-Click triggers a POST.
export async function unsubscribeOneClickPost(req: Request, res: Response) {
  const d = String(req.query.d || req.body?.d || '');
  const s = String(req.query.s || req.body?.s || '');
  const payload = verifyUnsubscribeToken(d, s);
  if (!payload) {
    res.status(400).send('Invalid');
    return;
  }

  let email = payload.e;
  let campaignId = payload.c;
  let recipientId: string | undefined;

  if (payload.r) {
    const recipient = await prisma.campaignRecipient.findUnique({
      where: { id: payload.r },
      include: { contact: true, campaign: true },
    });
    if (recipient && recipient.campaign.userId === payload.u) {
      email = recipient.contact.email;
      campaignId = campaignId || recipient.campaignId;
      recipientId = recipient.id;
    }
  }

  if (!email) {
    res.status(400).send('Invalid');
    return;
  }

  await applySuppression(payload.u, email, 'unsubscribe', campaignId, recipientId, req.body?.confirm === '1' ? 'list-unsubscribe' : 'one-click');
  if (req.body?.confirm === '1') {
    res
      .status(200)
      .type('html')
      .send(htmlPage('You are unsubscribed', `We’ve removed <strong>${escapeHtml(email)}</strong> from this sender’s mailing list.`));
    return;
  }
  res.status(200).type('text/plain').send('OK');
}

