import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.string().transform(Number).default('4000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY: z.string().default('7d'),
  // 64 hex chars are used as the raw AES key. Any other 64-character secret is hashed to 32 bytes.
  ENCRYPTION_KEY: z.string().length(64, 'ENCRYPTION_KEY must be 64 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // When behind nginx/Cloudflare/etc., set to 1 (or number of proxy hops) so Express and express-rate-limit
  // honor X-Forwarded-For. Unset or "0" for local direct access without a reverse proxy.
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v): false | number => {
      if (v == null || String(v).trim() === '') return false;
      const s = String(v).trim().toLowerCase();
      if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
      if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return 1;
      const n = Number.parseInt(String(v), 10);
      if (!Number.isNaN(n) && n >= 1) return n;
      return 1;
    }),
  // Public site URL used in notification emails. Example: https://sparkmailr.app
  PUBLIC_BASE_URL: z.string().optional(),
  // Cookie Domain for SparkMailer/InboxIQ SSO. Example: .sparkmailr.app
  SSO_COOKIE_DOMAIN: z.string().optional(),
  // Host that serves /unsubscribe and /track. Use the API origin so pixels and links hit this server.
  // Example: https://api.sparkmailr.app
  TRACKING_BASE_URL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  BATCH_SIZE: z.string().transform(Number).default('200'),
  SEND_RATE_PER_SECOND: z.string().transform(Number).default('10'),
  /** Parallel BullMQ jobs in the email worker (lower = fewer concurrent SMTP logins; many hosts limit connections). */
  EMAIL_WORKER_CONCURRENCY: z.string().transform(Number).default('2'),
  /** Max alternate SMTP hosts to try per recipient job when errors are failover-eligible. */
  SMTP_MAX_FAILOVERS_PER_JOB: z.string().transform(Number).default('4'),
  SKIP_QUOTA_CHECK: z.string().optional().transform((v) => v === '1' || v === 'true'),
  // Admin email for new support ticket notifications
  ADMIN_NOTIFICATION_EMAIL: z.string().email().optional(),
});

export type Env = z.infer<typeof envSchema>;

export const env = envSchema.parse(process.env);
