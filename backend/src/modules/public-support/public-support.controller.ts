import { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { APP_SETTINGS_ID, telegramHandleFromUrl } from '../../utils/telegram-support';

export async function getPublicSupport(_req: Request, res: Response) {
  const settings = await prisma.appSettings.findUnique({ where: { id: APP_SETTINGS_ID } });
  const telegramSupportUrl = settings?.telegramSupportUrl ?? null;
  res.json({
    telegramSupportUrl,
    telegramHandle: telegramHandleFromUrl(telegramSupportUrl),
  });
}
