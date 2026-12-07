import { Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../utils/prisma';
import { decrypt, encrypt } from '../../utils/crypto';
import { mapClientError } from '../../utils/client-error';
import { zodErrorMessage } from '../../utils/zod-error';
import type { AuthenticatedRequest } from '../../middleware/types';
import nodemailer from 'nodemailer';
import { resolveTxt } from 'dns/promises';
import { buildProtectiveHeaders, cleanDisplayName, sanitizeMailSubject } from '../../services/email-headers.service';
import { smtpRotationService } from '../../services/smtp-rotation.service';
import { resumeSmtpPausedCampaigns } from '../../services/campaign-send';
import { campaignEmailsSentByServer } from '../../services/smtp-send-limit';
import { extractNodemailerSmtpMeta } from '../../utils/nodemailer-error-meta';

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  host: z.string().trim().min(1, 'Host is required'),
  port: z.coerce.number({ invalid_type_error: 'Port must be a number from 1 to 65535' }).int().min(1).max(65535),
  secure: z.boolean().optional(),
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
  fromEmail: z.string().trim().email('From email must be a valid email address'),
  fromName: z.string().optional(),
  weight: z.coerce.number().int().min(1).max(1000).optional(),
  sendDelayMs: z.coerce.number().int().min(0).max(120_000).optional(),
  maxSendsPerMinute: z.coerce.number().int().min(0).max(10_000).optional(),
  maxSendsPerCampaign: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /** When false, server is not used for campaigns or rotation (SMTP test still works). */
  bulkSendEnabled: z.boolean().optional(),
});

function fail(res: Response, err: unknown) {
  console.error(err);
  if (res.headersSent) return;
  const mapped = mapClientError(err);
  res.status(mapped.status).json({ error: mapped.message });
}

const updateSchema = createSchema.partial();

function toPublic(server: {
  id: string;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  fromName: string | null;
  isActive: boolean;
  healthScore: number;
  weight: number;
  sendDelayMs: number;
  maxSendsPerMinute: number;
  maxSendsPerCampaign: number;
  bulkSendEnabled: boolean;
  campaignEmailsSent?: number;
}) {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    secure: server.secure,
    username: server.username,
    fromEmail: server.fromEmail,
    fromName: server.fromName ? cleanDisplayName(server.fromName) || null : null,
    isActive: server.isActive,
    healthScore: server.healthScore,
    weight: server.weight,
    sendDelayMs: server.sendDelayMs,
    maxSendsPerMinute: server.maxSendsPerMinute,
    maxSendsPerCampaign: server.maxSendsPerCampaign,
    bulkSendEnabled: server.bulkSendEnabled,
    campaignEmailsSent: server.campaignEmailsSent ?? 0,
  };
}

export async function list(req: AuthenticatedRequest, res: Response) {
  try {
    const servers = await prisma.smtpServer.findMany({
      where: { userId: req.user!.id },
      orderBy: { healthScore: 'desc' },
    });
    const sentByServer = await campaignEmailsSentByServer(req.user!.id);
    res.json(servers.map((s) => toPublic({ ...s, campaignEmailsSent: sentByServer.get(s.id) ?? 0 })));
  } catch (err) {
    fail(res, err);
  }
}

export async function getOne(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const server = await prisma.smtpServer.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!server) {
    res.status(404).json({ error: 'SMTP server not found' });
    return;
  }
  res.json(toPublic(server));
}

export async function create(req: AuthenticatedRequest, res: Response) {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }
  try {
    const passwordEnc = encrypt(parsed.data.password);
    const server = await prisma.smtpServer.create({
      data: {
        userId: req.user!.id,
        name: parsed.data.name,
        host: parsed.data.host,
        port: parsed.data.port,
        secure: parsed.data.secure ?? false,
        username: parsed.data.username,
        passwordEnc,
        fromEmail: parsed.data.fromEmail,
        fromName: parsed.data.fromName ? cleanDisplayName(parsed.data.fromName) || null : null,
        weight: parsed.data.weight ?? 10,
        sendDelayMs: parsed.data.sendDelayMs ?? 0,
        maxSendsPerMinute: parsed.data.maxSendsPerMinute ?? 0,
        maxSendsPerCampaign: parsed.data.maxSendsPerCampaign ?? 0,
        bulkSendEnabled: parsed.data.bulkSendEnabled ?? true,
      },
    });
    res.status(201).json(toPublic(server));
  } catch (err) {
    fail(res, err);
  }
}

export async function update(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }
  try {
    const existing = await prisma.smtpServer.findFirst({
      where: { id, userId: req.user!.id },
    });
    if (!existing) {
      res.status(404).json({ error: 'SMTP server not found' });
      return;
    }
    const { password, ...rest } = parsed.data;
    const updateData: {
    name?: string;
    host?: string;
    port?: number;
    secure?: boolean;
    username?: string;
    fromEmail?: string;
    fromName?: string | null;
    weight?: number;
    sendDelayMs?: number;
    maxSendsPerMinute?: number;
    maxSendsPerCampaign?: number;
    bulkSendEnabled?: boolean;
      passwordEnc?: string;
    } = { ...rest };
    if (typeof updateData.fromName === 'string') {
      updateData.fromName = cleanDisplayName(updateData.fromName) || null;
    }
    if (password) {
      updateData.passwordEnc = encrypt(password);
    }
    /** Only keys present in the JSON body count (avoids treating omitted fields as updates). */
    function bodyHas(key: keyof typeof rest): boolean {
      return Object.prototype.hasOwnProperty.call(rest, key);
    }
    const connectionTouched =
      password !== undefined ||
      bodyHas('host') ||
      bodyHas('port') ||
      bodyHas('username') ||
      bodyHas('secure') ||
      bodyHas('fromEmail') ||
      bodyHas('fromName') ||
      bodyHas('name');

    const server = await prisma.smtpServer.update({
      where: { id },
      data: {
        ...updateData,
        ...(connectionTouched
          ? {
              isActive: true,
              healthScore: 100,
              failureCount: 0,
              bounceCount: 0,
              avgResponseMs: 0,
              lastHealthAt: new Date(),
            }
          : {}),
      },
    });
    res.json(toPublic(server));
    if (server.isActive && server.bulkSendEnabled) {
      void resumeSmtpPausedCampaigns(req.user!.id).catch((err) => {
        console.warn('[SMTP] Could not resume paused campaigns', err);
      });
    }
  } catch (err) {
    fail(res, err);
  }
}

export async function remove(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const existing = await prisma.smtpServer.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!existing) {
    res.status(404).json({ error: 'SMTP server not found' });
    return;
  }
  await prisma.smtpServer.delete({ where: { id } });
  res.json({ success: true });
}

export async function deactivate(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const existing = await prisma.smtpServer.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!existing) {
    res.status(404).json({ error: 'SMTP server not found' });
    return;
  }
  const server = await prisma.smtpServer.update({
    where: { id },
    data: { isActive: false, lastHealthAt: new Date() },
  });
  res.json(toPublic(server));
}

export async function reactivate(req: AuthenticatedRequest, res: Response) {
  const { id } = req.params;
  const existing = await prisma.smtpServer.findFirst({
    where: { id, userId: req.user!.id },
  });

  if (!existing) {
    res.status(404).json({ error: 'SMTP server not found' });
    return;
  }

  const server = await prisma.smtpServer.update({
    where: { id },
    data: {
      isActive: true,
      healthScore: 100,
      failureCount: 0,
      bounceCount: 0,
      avgResponseMs: 0,
      lastHealthAt: new Date(),
    },
  });

  res.json(toPublic(server));
  if (server.bulkSendEnabled) {
    void resumeSmtpPausedCampaigns(req.user!.id).catch((err) => {
      console.warn('[SMTP] Could not resume paused campaigns', err);
    });
  }
}

const testStreamSchema = z.object({
  smtpServerId: z.string().min(1),
  toEmail: z.string().email(),
  subject: z.string().min(1).max(200).optional(),
});

type TestLogLevel = 'info' | 'success' | 'warn' | 'error';

function writeLog(res: Response, entry: { ts: string; level: TestLogLevel; step: string; message: string; data?: unknown }) {
  res.write(`${JSON.stringify(entry)}\n`);
}

async function bestEffortTxt(name: string) {
  try {
    const records = await resolveTxt(name);
    return records.map((chunks) => chunks.join(''));
  } catch {
    return [];
  }
}

const limitModeSchema = z.object({
  mode: z.enum(['pause', 'rotate']),
});

export async function updateLimitMode(req: AuthenticatedRequest, res: Response) {
  const parsed = limitModeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose pause or automatic rotation.' });
    return;
  }
  const user = await prisma.user.update({
    where: { id: req.user!.id },
    data: { smtpLimitMode: parsed.data.mode },
    select: { smtpLimitMode: true },
  });
  res.json(user);
}

export async function testStream(req: AuthenticatedRequest, res: Response) {
  const parsed = testStreamSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }

  const userId = req.user!.id;
  const { smtpServerId, toEmail } = parsed.data;
  const subject = parsed.data.subject?.trim() || 'SparkMailer SMTP Test';

  const smtp = await prisma.smtpServer.findFirst({ where: { id: smtpServerId, userId } });
  if (!smtp) {
    res.status(404).json({ error: 'SMTP server not found' });
    return;
  }

  // Stream newline-delimited JSON logs (works with fetch streaming + Authorization header)
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  (res as Response & { flushHeaders?: () => void }).flushHeaders?.();

  const startedAt = Date.now();
  const ts = () => new Date().toISOString();
  const fromEmail = smtp.fromEmail;
  const fromDomain = fromEmail.split('@')[1]?.toLowerCase();

  writeLog(res, { ts: ts(), level: 'info', step: 'init', message: `Starting SMTP test using “${smtp.name}” (${smtp.host}:${smtp.port})` });
  writeLog(res, { ts: ts(), level: 'info', step: 'init', message: `From: ${smtp.fromName ? `${smtp.fromName} <${fromEmail}>` : fromEmail}` });
  writeLog(res, { ts: ts(), level: 'info', step: 'init', message: `To: ${toEmail}` });

  if (fromDomain) {
    writeLog(res, { ts: ts(), level: 'info', step: 'dns', message: `Checking SPF/DMARC for ${fromDomain}…` });
    const spf = (await bestEffortTxt(fromDomain)).find((t) => t.toLowerCase().includes('v=spf1')) || null;
    const dmarc = (await bestEffortTxt(`_dmarc.${fromDomain}`)).find((t) => t.toLowerCase().includes('v=dmarc1')) || null;
    if (spf) writeLog(res, { ts: ts(), level: 'success', step: 'dns', message: 'SPF record found', data: spf });
    else writeLog(res, { ts: ts(), level: 'warn', step: 'dns', message: 'No SPF record found (recommended to reduce spam placement).' });
    if (dmarc) writeLog(res, { ts: ts(), level: 'success', step: 'dns', message: 'DMARC record found', data: dmarc });
    else writeLog(res, { ts: ts(), level: 'warn', step: 'dns', message: 'No DMARC record found (recommended for authentication and reporting).' });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.username, pass: decrypt(smtp.passwordEnc) },
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 45_000,
    });

    writeLog(res, { ts: ts(), level: 'info', step: 'connect', message: 'Connecting to SMTP server…' });
    await transporter.verify();
    writeLog(res, { ts: ts(), level: 'success', step: 'connect', message: 'SMTP connection verified (handshake + auth ok).' });

    const protective = buildProtectiveHeaders({
      userId,
      campaignId: undefined,
      recipientId: undefined,
      recipientEmail: toEmail,
      fromEmail,
      fromName: smtp.fromName ?? undefined,
      replyTo: fromEmail,
    });

    writeLog(res, { ts: ts(), level: 'info', step: 'send', message: 'Sending test email…' });
    const info = await transporter.sendMail({
      from: protective.from,
      to: toEmail,
      subject: sanitizeMailSubject(subject),
      text: 'This is a test email from SparkMailer to verify your SMTP configuration.',
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif"><h2 style="margin:0 0 8px">SMTP Test Email</h2><p style="margin:0 0 10px;color:#444">Your SMTP configuration is working.</p><p style="margin:0;color:#666;font-size:12px">Sent by SparkMailer at ${new Date().toISOString()}</p></div>`,
      replyTo: protective.replyTo,
      messageId: protective.messageId,
      date: protective.date,
      headers: protective.headers,
    });

    writeLog(res, {
      ts: ts(),
      level: 'success',
      step: 'send',
      message: 'Test email handed off to SMTP server.',
      data: { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, response: info.response },
    });

    await smtpRotationService.recordSuccess(smtp.id, Date.now() - startedAt);
    writeLog(res, { ts: ts(), level: 'success', step: 'health', message: 'SMTP server marked active after successful test.' });

    writeLog(res, { ts: ts(), level: 'success', step: 'done', message: `Completed in ${Date.now() - startedAt}ms` });
    res.end();
  } catch (err) {
    await smtpRotationService.recordFailure(smtp.id);
    const smtpMeta = extractNodemailerSmtpMeta(err);
    writeLog(res, {
      ts: ts(),
      level: 'error',
      step: 'error',
      message: smtpMeta.message,
      data: { smtp: smtpMeta },
    });
    writeLog(res, { ts: ts(), level: 'warn', step: 'health', message: 'SMTP health score was reduced because this test failed.' });
    res.end();
  }
}
