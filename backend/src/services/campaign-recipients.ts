import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';

/** Addresses that already have a finished send should not be mailed again. */
const PROCESSED_STATUSES = ['SENT', 'FAILED', 'BOUNCED'] as const;

export async function findProcessedEmails(userId: string, emails: string[]): Promise<Set<string>> {
  const normalized = [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  const found = new Set<string>();
  const chunkSize = 1000;

  for (let index = 0; index < normalized.length; index += chunkSize) {
    const chunk = normalized.slice(index, index + chunkSize);
    const rows = await prisma.$queryRaw<{ email: string }[]>(Prisma.sql`
      SELECT DISTINCT lower(c.email) AS email
      FROM "CampaignRecipient" r
      INNER JOIN "Contact" c ON c.id = r."contactId"
      INNER JOIN "Campaign" camp ON camp.id = r."campaignId"
      WHERE camp."userId" = ${userId}
        AND r.status::text IN (${Prisma.join(PROCESSED_STATUSES)})
        AND lower(c.email) IN (${Prisma.join(chunk)})
        AND NOT EXISTS (
          SELECT 1
          FROM "Contact" released
          INNER JOIN "List" released_list ON released_list.id = released."listId"
          WHERE released_list."userId" = ${userId}
            AND released."releasedAt" IS NOT NULL
            AND lower(released.email) = lower(c.email)
        )
    `);
    rows.forEach((row) => found.add(row.email));
  }

  return found;
}
