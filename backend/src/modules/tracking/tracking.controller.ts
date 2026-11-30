import { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { verifyUnsubscribeToken } from '../../services/email-headers.service';
import { verifyClickTarget } from '../../services/email-tracking-html';
import { publishCampaignTouch } from '../../realtime/publisher';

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

function clientMeta(req: Request) {
  const forwarded = req.headers['x-forwarded-for'];
  const ipHeader = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip = (ipHeader?.split(',')[0] || req.ip || '').trim() || null;
  const userAgent = req.get('user-agent')?.slice(0, 400) || null;
  return { ip, userAgent };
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
    const meta = clientMeta(req);
    try {
      await prisma.emailEvent.create({
        data: {
          campaignId: resolved.campaignId,
          recipientId: resolved.recipientId,
          email: resolved.email,
          domain: resolved.email.split('@')[1]?.toLowerCase(),
          eventType: 'OPENED',
          metadata: { source: 'native', stage: 'open', ip: meta.ip, userAgent: meta.userAgent },
        },
      });
      publishCampaignTouch(resolved.userId, resolved.campaignId);
    } catch (err) {
      console.error('[track] open record failed', err);
    }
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
    const since = new Date(Date.now() - 60_000);
    try {
      const recent = await prisma.emailEvent.findFirst({
        where: {
          campaignId: resolved.campaignId,
          email: resolved.email,
          eventType: 'CLICKED',
          createdAt: { gte: since },
          ...(resolved.recipientId ? { recipientId: resolved.recipientId } : {}),
          metadata: { path: ['url'], equals: target },
        },
        select: { id: true },
      });
      if (!recent) {
        const meta = clientMeta(req);
        await prisma.emailEvent.create({
          data: {
            campaignId: resolved.campaignId,
            recipientId: resolved.recipientId,
            email: resolved.email,
            domain: resolved.email.split('@')[1]?.toLowerCase(),
            eventType: 'CLICKED',
            metadata: {
              source: 'native',
              stage: 'click',
              url: target,
              ip: meta.ip,
              userAgent: meta.userAgent,
            },
          },
        });
        publishCampaignTouch(resolved.userId, resolved.campaignId);
      }
    } catch (err) {
      console.error('[track] click record failed', err);
    }
  }

  res.redirect(302, target);
}
