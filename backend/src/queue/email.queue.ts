import { Queue } from 'bullmq';
import { env } from '../config';
import { QUEUE_NAMES } from '../config/constants';

const connection = {
  host: new URL(env.REDIS_URL).hostname,
  port: parseInt(new URL(env.REDIS_URL).port || '6379', 10),
  maxRetriesPerRequest: null,
};

export interface EmailJobData {
  campaignId: string;
  recipientId: string;
  contactId: string;
  email: string;
  subject: string;
  html: string;
  text?: string;
  fromEmail: string;
  fromName?: string;
  replyTo?: string;
  userId: string;
  /** When set, sends use this server (same as campaign start) instead of random rotation. */
  smtpServerId?: string;
  attachments?: { filename: string; contentType: string; content: string }[];
}

export const emailQueue = new Queue<EmailJobData>(QUEUE_NAMES.EMAIL_SEND, {
  connection,
  defaultJobOptions: {
    // Retrying the same SMTP login after 535/lockout often makes things worse; worker uses UnrecoverableError for auth failures.
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 8000,
    },
    removeOnComplete: {
      age: 3600,
      count: 10000,
    },
  },
});

export async function addEmailJob(data: EmailJobData) {
  const jobId = `${data.campaignId}-${data.recipientId}`;
  const existing = await emailQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'completed' || state === 'failed') {
      await existing.remove();
    } else {
      return existing;
    }
  }
  try {
    return await emailQueue.add('send', data, { jobId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/already exists|jobid/i.test(message)) {
      return emailQueue.getJob(jobId);
    }
    throw err;
  }
}

export async function addEmailBatch(data: EmailJobData[]) {
  const jobs = data.map((d) => ({
    name: 'send' as const,
    data: d,
    opts: { jobId: `${d.campaignId}-${d.recipientId}` },
  }));
  return emailQueue.addBulk(jobs);
}
