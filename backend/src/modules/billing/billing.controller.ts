import { Request, Response } from 'express';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { env } from '../../config';
import { prisma } from '../../utils/prisma';
import { setSsoCookie } from '../../utils/sso-cookie';
import type { AuthenticatedRequest } from '../../middleware/types';
import { listActivePlans } from '../../services/plan.service';
import {
  createCheckout,
  getInvoiceForUser,
  getPendingInvoiceForUser,
  listPublicPaymentMethods,
  submitInvoiceTx,
  verifyInvoicePayment,
} from '../../services/billing.service';

const checkoutSchema = z.object({
  email: z.string().email().transform((s) => s.trim().toLowerCase()),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  name: z.string().trim().max(120).optional(),
  planCode: z.string().min(1),
  currencyId: z.string().uuid(),
});

const submitSchema = z.object({
  txHash: z.string().trim().min(8, 'Transaction hash is required'),
});

function formatZodError(err: z.ZodError): string {
  const first = err.errors[0];
  if (first) {
    const path = first.path.join('.');
    return path ? `${path}: ${first.message}` : first.message;
  }
  return 'Validation failed';
}

function issueSessionTokens(user: {
  id: string;
  email: string;
  name: string | null;
  role: string;
  licenseId: string | null;
  status: string;
}) {
  const accessToken = jwt.sign(
    {
      userId: user.id,
      email: user.email,
      role: user.role,
      licenseId: user.licenseId,
      status: user.status,
      type: 'access',
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRY } as jwt.SignOptions
  );
  const refreshToken = jwt.sign({ userId: user.id, type: 'refresh' }, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRY,
  } as jwt.SignOptions);
  return { accessToken, refreshToken };
}

function statusOf(err: unknown): number {
  return typeof err === 'object' && err && 'status' in err && typeof (err as { status: unknown }).status === 'number'
    ? (err as { status: number }).status
    : 500;
}

export async function listPlans(_req: Request, res: Response) {
  res.json(await listActivePlans());
}

export async function listMethods(_req: Request, res: Response) {
  res.json(await listPublicPaymentMethods());
}

export async function checkout(req: Request, res: Response) {
  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  try {
    const result = await createCheckout(parsed.data);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: result.user.id } });
    const tokens = issueSessionTokens(user);
    res.status(201).json({
      ...result,
      ...tokens,
      expiresIn: env.JWT_ACCESS_EXPIRY,
    });
  } catch (err) {
    res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : 'Checkout failed' });
  }
}

export async function getInvoice(req: AuthenticatedRequest, res: Response) {
  const invoice = await getInvoiceForUser(req.params.id, req.user!.id);
  if (!invoice) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  if (invoice.status === 'AWAITING_CONFIRMATIONS' && invoice.txHash) {
    try {
      const verified = await verifyInvoicePayment(invoice.id);
      if (verified.activated) {
        const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
        setSsoCookie(res, user.id);
      }
      res.json(verified);
      return;
    } catch (err) {
      res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : 'Verification failed' });
      return;
    }
  }
  res.json({ invoice, activated: invoice.status === 'PAID' });
}

export async function getPending(req: AuthenticatedRequest, res: Response) {
  res.json({ invoice: await getPendingInvoiceForUser(req.user!.id) });
}

export async function submitTx(req: AuthenticatedRequest, res: Response) {
  const parsed = submitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatZodError(parsed.error) });
    return;
  }
  try {
    const result = await submitInvoiceTx(req.params.id, req.user!.id, parsed.data.txHash);
    if (result.activated) {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
      setSsoCookie(res, user.id);
      const tokens = issueSessionTokens(user);
      res.json({
        ...result,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          licenseId: user.licenseId,
          planId: user.planId,
        },
        ...tokens,
      });
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : 'Could not verify payment' });
  }
}
