export type RecipientStatusName = 'PENDING' | 'SENT' | 'FAILED' | 'BOUNCED' | 'SKIPPED';

export type CampaignProgressCounts = {
  acceptedCount: number;
  failedCount: number;
  bouncedCount: number;
  skippedCount: number;
  pendingCount: number;
  processedCount: number;
  remainingCount: number;
  recipientStatusCounts: Record<string, number>;
};

const EMPTY: CampaignProgressCounts = {
  acceptedCount: 0,
  failedCount: 0,
  bouncedCount: 0,
  skippedCount: 0,
  pendingCount: 0,
  processedCount: 0,
  remainingCount: 0,
  recipientStatusCounts: {},
};

export function progressFromStatusRows(
  rows: { status: string; _count: number }[]
): CampaignProgressCounts {
  const recipientStatusCounts: Record<string, number> = {};
  for (const row of rows) {
    recipientStatusCounts[row.status] = row._count;
  }
  const acceptedCount = recipientStatusCounts.SENT ?? 0;
  const failedCount = recipientStatusCounts.FAILED ?? 0;
  const bouncedCount = recipientStatusCounts.BOUNCED ?? 0;
  const skippedCount = recipientStatusCounts.SKIPPED ?? 0;
  const pendingCount = recipientStatusCounts.PENDING ?? 0;
  const processedCount = acceptedCount + failedCount + bouncedCount + skippedCount;
  return {
    acceptedCount,
    failedCount,
    bouncedCount,
    skippedCount,
    pendingCount,
    processedCount,
    remainingCount: pendingCount,
    recipientStatusCounts,
  };
}

export function emptyCampaignProgress(): CampaignProgressCounts {
  return { ...EMPTY, recipientStatusCounts: {} };
}
