import './utils/express-async';
import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config';
import { accountLimiter, apiLimiter, recipientLimiter, writeLimiter } from './middleware/rate-limit';
import authRoutes from './modules/auth/auth.routes';
import adminRoutes from './modules/admin/admin.routes';
import campaignsRoutes from './modules/campaigns/campaigns.routes';
import listsRoutes from './modules/lists/lists.routes';
import supportRoutes from './modules/support/support.routes';
import templatesRoutes from './modules/templates/templates.routes';
import smtpRoutes from './modules/smtp/smtp.routes';
import cookiesRoutes from './modules/cookies/cookies.routes';
import dashboardRoutes from './modules/dashboard/dashboard.routes';
import deliverabilityRoutes from './modules/deliverability/deliverability.routes';
import publicStatusRoutes from './modules/public-status/public-status.routes';
import publicSupportRoutes from './modules/public-support/public-support.routes';
import unsubscribeRoutes from './modules/unsubscribe/unsubscribe.routes';
import trackingRoutes from './modules/tracking/tracking.routes';
import { attachWebSocketGateway, broadcastToUser } from './realtime/ws-gateway';
import { startRealtimeRedisSubscriber } from './realtime/redis-subscriber';
import { assertEncryptionRoundTrip } from './utils/crypto';
import { mapClientError } from './utils/client-error';
import { ensureSmtpSchema } from './utils/ensure-smtp-schema';
import { ensureListSchema } from './utils/ensure-list-schema';
import { ensureBillingSchema } from './utils/ensure-billing-schema';
import { ensureAppSchema } from './utils/ensure-app-schema';
import billingRoutes from './modules/billing/billing.routes';
import plansRoutes from './modules/billing/plans.routes';

const app = express();

if (env.TRUST_PROXY !== false) {
  app.set('trust proxy', env.TRUST_PROXY);
}

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
  })
);

const allowedOrigins = env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, origin);
      cb(null, false);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get('/health', (_, res) => res.json({ status: 'ok' }));

app.use('/api', apiLimiter, accountLimiter, writeLimiter);
app.use('/track', recipientLimiter);
app.use('/unsubscribe', recipientLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/plans', plansRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/campaigns', campaignsRoutes);
app.use('/api/lists', listsRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/templates', templatesRoutes);
app.use('/api/smtp-servers', smtpRoutes);
app.use('/api/cookies', cookiesRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/deliverability', deliverabilityRoutes);
app.use('/api/public/status', publicStatusRoutes);
app.use('/api/public/support', publicSupportRoutes);
app.use('/unsubscribe', unsubscribeRoutes);
app.use('/track', trackingRoutes);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  if (res.headersSent) {
    res.end();
    return;
  }
  const mapped = mapClientError(err);
  res.status(mapped.status).json({ error: mapped.message });
});

const server = http.createServer(app);
attachWebSocketGateway(server);
startRealtimeRedisSubscriber((userId, message) => {
  broadcastToUser(userId, message);
});

async function start() {
  try {
    assertEncryptionRoundTrip();
    console.log('[crypto] Encryption round-trip ok');
  } catch (err) {
    console.error('[crypto] Encryption check failed', err);
  }
  try {
    await ensureSmtpSchema();
    await ensureListSchema();
    await ensureBillingSchema();
    await ensureAppSchema();
  } catch (err) {
    console.error('[schema] schema check failed', err);
  }
  server.listen(env.PORT, () => {
    console.log(`[API] Server running on port ${env.PORT}`);
    console.log(`[API] WebSocket gateway at ws://localhost:${env.PORT}/ws`);
  });
}

void start();
