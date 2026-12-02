import { prisma } from './prisma';

/** Production images do not ship the Prisma CLI, so add the recycle flag on boot. */
export async function ensureListSchema(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'ALTER TABLE "List" ADD COLUMN IF NOT EXISTS "isRecycle" BOOLEAN NOT NULL DEFAULT false'
  );
  await prisma.$executeRawUnsafe(
    'CREATE INDEX IF NOT EXISTS "List_userId_isRecycle_idx" ON "List"("userId", "isRecycle")'
  );
  await prisma.$executeRawUnsafe(
    'CREATE UNIQUE INDEX IF NOT EXISTS "List_one_recycle_per_user" ON "List"("userId") WHERE "isRecycle" = true'
  );
  await prisma.$executeRawUnsafe(
    'ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "releasedAt" TIMESTAMP(3)'
  );
}
