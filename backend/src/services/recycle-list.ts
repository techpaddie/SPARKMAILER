import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { findProcessedEmails } from './campaign-recipients';

const RECYCLE_NAME = 'Recycle List';
const RECYCLE_DESCRIPTION =
  'Addresses that were sent or permanently failed. Active mailing lists no longer include them.';

async function refreshContactCount(listId: string) {
  const contactCount = await prisma.contact.count({ where: { listId, releasedAt: null } });
  await prisma.list.update({ where: { id: listId }, data: { contactCount } });
}

export async function getOrCreateRecycleList(userId: string) {
  const existing = await prisma.list.findFirst({
    where: { userId, isRecycle: true },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) return existing;

  try {
    return await prisma.list.create({
      data: {
        userId,
        name: RECYCLE_NAME,
        description: RECYCLE_DESCRIPTION,
        isRecycle: true,
      },
    });
  } catch (err) {
    const again = await prisma.list.findFirst({
      where: { userId, isRecycle: true },
      orderBy: { createdAt: 'asc' },
    });
    if (again) return again;
    throw err;
  }
}

/**
 * Move one contact off its active list and onto the user's Recycle List.
 * Campaign history stays attached to the address.
 */
export async function recycleContact(userId: string, contactId: string): Promise<boolean> {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    include: { list: { select: { id: true, userId: true, isRecycle: true } } },
  });
  if (!contact || contact.list.userId !== userId || contact.list.isRecycle) return false;

  const recycle = await getOrCreateRecycleList(userId);
  const sourceListId = contact.list.id;
  const emailKey = contact.email.trim().toLowerCase();

  const alreadyThere = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Contact"
    WHERE "listId" = ${recycle.id}
      AND lower(email) = ${emailKey}
      AND id <> ${contact.id}
    LIMIT 1
  `;
  const existingId = alreadyThere[0]?.id;

  await prisma.$transaction(async (tx) => {
    if (existingId) {
      const recipients = await tx.campaignRecipient.findMany({
        where: { contactId: contact.id },
        select: { id: true, campaignId: true },
      });
      for (const recipient of recipients) {
        const clash = await tx.campaignRecipient.findFirst({
          where: { campaignId: recipient.campaignId, contactId: existingId },
          select: { id: true },
        });
        if (clash) {
          await tx.emailEvent.updateMany({
            where: { recipientId: recipient.id },
            data: { recipientId: clash.id },
          });
          await tx.campaignRecipient.delete({ where: { id: recipient.id } });
        } else {
          await tx.campaignRecipient.update({
            where: { id: recipient.id },
            data: { contactId: existingId },
          });
        }
      }
      await tx.contact.delete({ where: { id: contact.id } });
      await tx.contact.update({
        where: { id: existingId },
        data: { releasedAt: null },
      });
      return;
    }

    await tx.contact.update({
      where: { id: contact.id },
      data: { listId: recycle.id, releasedAt: null },
    });
  });

  await refreshContactCount(sourceListId);
  await refreshContactCount(recycle.id);
  return true;
}

/** Catch up addresses that were sent or failed before the Recycle List existed. */
export async function recycleProcessedContacts(): Promise<number> {
  let moved = 0;
  for (let pass = 0; pass < 50; pass += 1) {
    const rows = await prisma.$queryRaw<{ contactId: string; userId: string }[]>`
      SELECT DISTINCT r."contactId" AS "contactId", camp."userId" AS "userId"
      FROM "CampaignRecipient" r
      INNER JOIN "Campaign" camp ON camp.id = r."campaignId"
      INNER JOIN "Contact" c ON c.id = r."contactId"
      INNER JOIN "List" l ON l.id = c."listId"
      WHERE r.status IN ('SENT', 'FAILED', 'BOUNCED')
        AND l."isRecycle" = false
      LIMIT 200
    `;
    if (rows.length === 0) break;
    let passMoved = 0;
    for (const row of rows) {
      try {
        if (await recycleContact(row.userId, row.contactId)) passMoved += 1;
      } catch (err) {
        console.warn('[Recycle] Could not move contact', row.contactId, err);
      }
    }
    moved += passMoved;
    if (passMoved === 0) break;
  }
  if (moved > 0) console.log(`[Recycle] Moved ${moved} sent or failed address(es) to Recycle List`);
  return moved;
}

/** Drop addresses that were already sent, failed, or parked on the Recycle List. */
export async function partitionMailingEmails(userId: string, emails: string[]): Promise<{ allowed: string[]; held: number }> {
  const processed = await findProcessedEmails(userId, emails);
  const heldOnRecycle = new Set<string>();
  const recycle = await prisma.list.findFirst({ where: { userId, isRecycle: true }, select: { id: true } });
  const normalized = [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];

  if (recycle && normalized.length > 0) {
    const chunkSize = 1000;
    for (let index = 0; index < normalized.length; index += chunkSize) {
      const chunk = normalized.slice(index, index + chunkSize);
      const rows = await prisma.$queryRaw<{ email: string }[]>`
        SELECT lower(email) AS email
        FROM "Contact"
        WHERE "listId" = ${recycle.id}
          AND "releasedAt" IS NULL
          AND lower(email) IN (${Prisma.join(chunk)})
      `;
      rows.forEach((row) => heldOnRecycle.add(row.email));
    }
  }

  const allowed: string[] = [];
  const seen = new Set<string>();
  let held = 0;
  for (const email of emails) {
    const key = email.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (processed.has(key) || heldOnRecycle.has(key)) held += 1;
    else allowed.push(email.trim());
  }
  return { allowed, held };
}

/**
 * Remove Recycle List addresses for good.
 * Send rows that point at those contacts are removed first so the contact delete can succeed.
 * Pass contactIds to delete a selection; omit it to delete every visible address.
 */
export async function purgeRecycleContacts(
  userId: string,
  listId: string,
  contactIds?: string[]
): Promise<number> {
  const list = await prisma.list.findFirst({
    where: { id: listId, userId, isRecycle: true },
    select: { id: true },
  });
  if (!list) return -1;

  const requested = contactIds ? [...new Set(contactIds)] : null;
  let deleted = 0;

  for (;;) {
    const batch = await prisma.contact.findMany({
      where: {
        listId,
        releasedAt: null,
        ...(requested ? { id: { in: requested } } : {}),
      },
      select: { id: true },
      take: 200,
    });
    if (batch.length === 0) break;
    const ids = batch.map((contact) => contact.id);

    await prisma.$transaction(async (tx) => {
      const recipients = await tx.campaignRecipient.findMany({
        where: { contactId: { in: ids } },
        select: { id: true },
      });
      const recipientIds = recipients.map((recipient) => recipient.id);
      if (recipientIds.length > 0) {
        await tx.emailEvent.deleteMany({ where: { recipientId: { in: recipientIds } } });
        await tx.campaignRecipient.deleteMany({ where: { id: { in: recipientIds } } });
      }
      await tx.contact.deleteMany({ where: { id: { in: ids } } });
    });

    deleted += ids.length;
    if (requested && deleted >= requested.length) break;
  }

  await refreshContactCount(listId);
  return deleted;
}

/** Take one address off the Recycle List so it can be mailed again. History is kept. */
export async function releaseRecycleContact(userId: string, listId: string, contactId: string): Promise<boolean> {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, listId, list: { userId, isRecycle: true } },
  });
  if (!contact) return false;
  await prisma.contact.update({
    where: { id: contact.id },
    data: { releasedAt: new Date() },
  });
  await refreshContactCount(listId);
  return true;
}
