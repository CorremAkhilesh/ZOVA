import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { changeRoleByEmail, SYSTEM_ACTOR } from '../admin/role-change.ts';
import { type Auth, createAuth, type NewLogin } from '../auth/auth.ts';
import { type CounterStore, MemoryCounterStore, RedisCounterStore } from '../auth/counter-store.ts';
import { OtpThrottle } from '../auth/otp-throttle.ts';
import { redisSecondaryStorage } from '../auth/secondary-storage.ts';
import type { Env } from '../config/env.ts';
import { registerModels } from '../db/models.ts';
import { createEmailQueue } from '../jobs/email-queue.ts';
import { createBullConnection } from '../lib/redis.ts';
import { directDispatcher, type EmailDispatcher, queueDispatcher } from '../mail/dispatcher.ts';
import { loginAlertEmail } from '../mail/templates/login-alert-email.tsx';
import { describeDevice } from '../security/devices.ts';
import { createRevokeToken } from '../security/security-tokens.ts';

declare module 'fastify' {
  interface FastifyInstance {
    auth: Auth;
    otpThrottle: OtpThrottle;
    /** Expiring counters/locks (Redis when available). */
    counterStore: CounterStore;
    /** How emails leave the API (the BullMQ queue with Redis). */
    emailDispatcher: EmailDispatcher;
  }
}

interface AuthPluginOptions {
  env: Env;
  /** Override email delivery (tests). Default: queue with Redis, direct send otherwise. */
  dispatcher?: EmailDispatcher;
}

async function createDispatcher(app: FastifyInstance, env: Env): Promise<EmailDispatcher> {
  if (app.redis instanceof Redis && env.REDIS_URL) {
    const connection = createBullConnection(env.REDIS_URL, 'zuvo-api-queue');
    const queue = createEmailQueue(connection);
    app.addHook('onClose', async () => {
      await queue.close();
      await connection.quit();
    });
    return queueDispatcher(queue);
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('Redis is required in production to queue emails');
  }
  app.log.warn('no Redis: emails are sent directly (development/test only)');
  return directDispatcher(app.mailer, app.log);
}

/** New-login alert: queued email with a single-use "This wasn't me" link. Never fails a sign-in. */
function newLoginAlert(app: FastifyInstance, env: Env, dispatcher: EmailDispatcher) {
  return async (login: NewLogin) => {
    try {
      const token = await createRevokeToken(app, login.userId);
      // The token travels in the fragment: never sent to servers, proxies or Referer headers.
      const notMeUrl = `${env.APP_URL}/security/not-me#token=${token}`;
      const message = await loginAlertEmail(login.email, {
        device: describeDevice(login.userAgent),
        signedInAt: login.signedInAt,
        notMeUrl,
        language: login.language,
      });
      await dispatcher.dispatch(message, 'login-alert');
    } catch (error) {
      app.log.error({ err: error, userId: login.userId }, 'new-login alert failed');
    }
  };
}

async function setupAuth(app: FastifyInstance, options: AuthPluginOptions) {
  const { env } = options;
  const redis = app.redis instanceof Redis ? app.redis : null;
  const db = app.mongo.db;
  if (!db) throw new Error('MongoDB is not connected');

  // Index definitions for Better Auth's collections (built here outside production).
  registerModels(app.mongo);

  const counterStore: CounterStore = redis
    ? new RedisCounterStore(redis)
    : new MemoryCounterStore();
  const throttle = new OtpThrottle(counterStore, {
    ipLimitPerHour: () => app.settings.current().otpIpLimitPerHour,
    failuresPerDay: () => app.settings.current().otpFailuresPerEmailPerDay,
  });

  const dispatcher = options.dispatcher ?? (await createDispatcher(app, env));
  const auth = createAuth({
    db: db as unknown as Parameters<typeof createAuth>[0]['db'],
    client: app.mongo.getClient() as unknown as Parameters<typeof createAuth>[0]['client'],
    secret: env.AUTH_SECRET,
    baseURL: env.API_URL,
    trustedOrigins: [...new Set([env.APP_URL, ...env.CORS_ORIGINS])],
    production: env.NODE_ENV === 'production',
    policy: { allowedDomains: env.ALLOWED_EMAIL_DOMAINS, adminEmails: env.ADMIN_EMAILS },
    throttle,
    dispatcher,
    onNewLogin: newLoginAlert(app, env, dispatcher),
    // Registered after this plugin, so looked up when a session is actually deleted.
    onSessionDeleted: (sessionId) => {
      app.realtime.revokeSession(sessionId, 'revoked');
      app.push.sessionEnded(sessionId);
    },
    onAdminEmailSignIn: async (email) => {
      const result = await changeRoleByEmail(app.mongo, {
        email,
        role: 'admin',
        actor: SYSTEM_ACTOR,
      });
      if (result.changed)
        app.log.warn({ userId: result.userId }, 'promoted to admin by ADMIN_EMAILS');
    },
    secondaryStorage: redis ? redisSecondaryStorage(redis) : undefined,
    rateLimitEnabled: env.NODE_ENV !== 'test',
    sessionDays: () => app.settings.current().sessionDays,
  });

  app.decorate('auth', auth);
  app.decorate('otpThrottle', throttle);
  app.decorate('counterStore', counterStore);
  app.decorate('emailDispatcher', dispatcher);
  app.decorateRequest('auth', null);

  // Better Auth's own HTTP endpoints are deliberately NOT mounted: the app uses only our typed
  // routes, which call auth.api in-process. Mounting /v1/auth/* exposed get-session and
  // list-sessions (raw session tokens in JSON, readable by any script), and sign-in /
  // check-verification-otp paths that skip our per-IP limit and attempt counter.
}

export const authPlugin = fp(setupAuth, {
  name: 'auth',
  fastify: '5.x',
  dependencies: ['mongo', 'redis', 'services'],
});
