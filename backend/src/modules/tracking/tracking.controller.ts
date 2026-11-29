import { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { verifyUnsubscribeToken } from '../../services/email-headers.service';
import { verifyClickTarget } from '../../services/email-tracking-html';

const PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function resolveToken(d: string, s: string) {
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

function sendPixel(res: Response) {
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.status(200).send(PIXEL_GIF);
}

export async function openPixel(req: Request, res: Response) {
  const d = String(req.query.d || '');
  const s = String(req.query.s || '');
  const resolved = await resolveToken(d, s);
  if (!resolved?.campaignId) {
    sendPixel(res);
    return;
  }

  const since = new Date(Date.now() - 60_000);
  const recent = await prisma.emailEvent.findFirst({
    where: {
      campaignId: resolved.campaignId,
      email: resolved.email,
      eventType: 'OPENED',
      createdAt: { gte: since },
      ...(resolved.recipientId ? { recipientId: resolved.recipientId } : {}),
    },
    select: { id: true },
  });

  if (!recent) {
    await prisma.emailEvent.create({
      data: {
        campaignId: resolved.campaignId,
        recipientId: resolved.recipientId,
        email: resolved.email,
        domain: resolved.email.split('@')[1]?.toLowerCase(),
        eventType: 'OPENED',
        metadata: { source: 'native', stage: 'open' },
      },
    });
  }

  sendPixel(res);
}

export async function clickRedirect(req: Request, res: Response) {
  const d = String(req.query.d || '');
  const s = String(req.query.s || '');
  const target = verifyClickTarget(String(req.query.u || ''), String(req.query.h || ''));
  if (!target) {
    res.status(400).type('html').send('Invalid link');
    return;
  }

  const resolved = await resolveToken(d, s);
  if (resolved?.campaignId) {
    await prisma.emailEvent.create({
      data: {
        campaignId: resolved.campaignId,
        recipientId: resolved.recipientId,
        email: resolved.email,
        domain: resolved.email.split('@')[1]?.toLowerCase(),
        eventType: 'CLICKED',
        metadata: { source: 'native', stage: 'click', url: target },
      },
    });
  }

  res.redirect(302, target);
}
