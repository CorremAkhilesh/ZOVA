import { adminUserStatusResponseSchema, apiErrorSchema } from '@zuvo/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  headers,
  me,
  outbox,
  readOtp,
  requestOtp,
  signIn,
  verifyOtp,
} from '../../../test/auth-helpers.ts';
import { buildTestApp } from '../../../test/helpers.ts';
import { generateVapidKeys } from '../../push/vapid.ts';

type TestApp = Awaited<ReturnType<typeof buildTestApp>>;
let current: TestApp | undefined;

async function start(envOverrides: Record<string, string> = {}, deps = {}) {
  current = await buildTestApp(deps, envOverrides);
  return current.app;
}

afterEach(async () => {
  vi.useRealTimers();
  await current?.cleanup();
  current = undefined;
});

const DOMAIN_MESSAGE = 'Only @corremadvisory.com email addresses can use Team Chat';

describe('organization-only access', () => {
  it.each([
    'user@corremadvisory.com.evil.com',
    'user@evilcorremadvisory.com',
    'user@sub.corremadvisory.com',
    'user@gmail.com',
    'us er@corremadvisory.com',
    'user@evil.com@corremadvisory.com',
  ])('rejects %s with 403 before any code is generated or emailed', async (address) => {
    const app = await start();
    const response = await requestOtp(app, address);
    // Malformed addresses fail validation; well-formed outsiders get the domain error.
    if (response.statusCode === 400) {
      expect(response.json().code).toBe('VALIDATION_FAILED');
    } else {
      expect(response.statusCode).toBe(403);
      expect(apiErrorSchema.parse(response.json())).toMatchObject({
        code: 'EMAIL_DOMAIN_NOT_ALLOWED',
        message: DOMAIN_MESSAGE,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outbox(app).outbox).toHaveLength(0);
    expect(await app.mongo.collection('verification').countDocuments()).toBe(0);
  });

  it('re-checks the domain on verify', async () => {
    const app = await start();
    const response = await verifyOtp(app, 'user@gmail.com', '123456');
    expect(response.statusCode).toBe(403);
    expect(response.json().message).toBe(DOMAIN_MESSAGE);
  });
});

describe('rate limits', () => {
  const email = 'rahul@corremadvisory.com';

  it('enforces the 60 s resend cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await start();
    expect((await requestOtp(app, email)).statusCode).toBe(200);
    const again = await requestOtp(app, email);
    expect(again.statusCode).toBe(429);
    expect(again.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(again.json().details.retryAfterSeconds).toBeGreaterThan(50);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await requestOtp(app, email)).statusCode).toBe(200);
  });

  it('allows at most 5 codes per email per hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await requestOtp(app, email)).statusCode);
      vi.setSystemTime(Date.now() + 61_000);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('locks an email for a day after 15 wrong codes, whatever new codes were requested', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await start();
    let previous: string | undefined;
    const freshCode = async () => {
      vi.setSystemTime(Date.now() + 61_000);
      expect((await requestOtp(app, email)).statusCode).toBe(200);
      previous = await readOtp(app, email, previous);
      return previous;
    };
    const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
    // Five wrong guesses on each of the first two codes, four on the third: 14 so far.
    for (const guesses of [5, 5, 4]) {
      const code = await freshCode();
      for (let i = 0; i < guesses; i++) await verifyOtp(app, email, wrong(code));
    }
    // A new code used to reset every count: the 15th wrong guess now ends the day.
    const code = await freshCode();
    expect((await verifyOtp(app, email, wrong(code))).statusCode).toBe(400);
    const right = await verifyOtp(app, email, code);
    expect(right.statusCode).toBe(429);
    expect(right.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(right.json().details.retryAfterSeconds).toBeGreaterThan(23 * 3600);
    vi.setSystemTime(Date.now() + 3601_000);
    expect((await requestOtp(app, email)).statusCode).toBe(429);
    // A day later the email works again.
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    expect(await verifyOtp(app, email, await freshCode()).then((r) => r.statusCode)).toBe(200);
  }, 120_000);

  it('limits code requests per IP, counting rejected domains too', async () => {
    const app = await start({ OTP_IP_LIMIT_PER_HOUR: '3' });
    const results = [
      (await requestOtp(app, 'a@corremadvisory.com')).statusCode,
      (await requestOtp(app, 'b@gmail.com')).statusCode,
      (await requestOtp(app, 'c@corremadvisory.com')).statusCode,
      (await requestOtp(app, 'd@corremadvisory.com')).statusCode,
    ];
    expect(results).toEqual([200, 403, 200, 429]);
  });
});

const DAY = 24 * 3600 * 1000;
const lifetimeDays = (session: { createdAt: string; expiresAt: string }) =>
  (Date.parse(session.expiresAt) - Date.parse(session.createdAt)) / DAY;

describe('absolute 30-day sessions', () => {
  it('still signed in on day 29, never extended by use, SESSION_EXPIRED after 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await start();
    const { cookie, response } = await signIn(app, 'neha@corremadvisory.com');
    const { session } = response.json();
    const expiresAt = session.expiresAt as string;
    expect(lifetimeDays(session)).toBeCloseTo(30, 3);
    const signedInAt = Date.now();

    // Activity on days 1, 10, 20 and 29 must not move the expiry.
    for (const days of [1, 10, 20, 29]) {
      vi.setSystemTime(signedInAt + days * DAY);
      const active = await me(app, cookie);
      expect(active.statusCode, `day ${days}`).toBe(200);
      expect(active.json().session.expiresAt).toBe(expiresAt);
    }

    vi.setSystemTime(signedInAt + 30 * DAY + 60_000);
    const expired = await me(app, cookie);
    expect(expired.statusCode).toBe(401);
    expect(expired.json().code).toBe('SESSION_EXPIRED');
  });

  it('SESSION_DAYS in env sets the default length', async () => {
    const app = await start({ SESSION_DAYS: '14' });
    const { response } = await signIn(app, 'ravi@corremadvisory.com');
    expect(lifetimeDays(response.json().session)).toBeCloseTo(14, 3);
  });

  it('Admin → Settings changes the length of new sign-ins only, audited', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await start();
    const admin = await signIn(app, 'admin@corremadvisory.com');
    const before = await signIn(app, 'asha@corremadvisory.com');
    expect(lifetimeDays(before.response.json().session)).toBeCloseTo(30, 3);

    const saved = await app.inject({
      method: 'PUT',
      url: '/v1/admin/settings',
      headers: headers(admin.cookie),
      payload: { changes: { sessionDays: 10 }, reason: 'Shorter sign-ins' },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const audit = await app.inject({
      method: 'GET',
      url: '/v1/admin/audit-log?limit=1',
      headers: headers(admin.cookie),
    });
    expect(audit.json().items[0]).toMatchObject({
      action: 'settings.change',
      reason: 'Shorter sign-ins',
      details: { setting: 'sessionDays', from: 30, to: 10 },
    });

    const after = await signIn(app, 'bharat@corremadvisory.com');
    expect(lifetimeDays(after.response.json().session)).toBeCloseTo(10, 3);

    // Day 11: the new sign-in has ended; the one from before keeps its own 30 days.
    vi.setSystemTime(Date.now() + 11 * DAY);
    expect((await me(app, after.cookie)).json().code).toBe('SESSION_EXPIRED');
    const kept = await me(app, before.cookie);
    expect(kept.statusCode).toBe(200);
    expect(kept.json().session.expiresAt).toBe(before.response.json().session.expiresAt);
  });

  it('refuses a length outside 1 to 90 days', async () => {
    const app = await start();
    const admin = await signIn(app, 'admin@corremadvisory.com');
    for (const sessionDays of [0, 91, 7.5]) {
      const response = await app.inject({
        method: 'PUT',
        url: '/v1/admin/settings',
        headers: headers(admin.cookie),
        payload: { changes: { sessionDays }, reason: 'Try it' },
      });
      expect(response.statusCode, String(sessionDays)).toBe(400);
    }
  });
});

describe('admin deactivate / reactivate', () => {
  async function setup() {
    const app = await start();
    const admin = await signIn(app, 'admin@corremadvisory.com');
    const user = await signIn(app, 'meera@corremadvisory.com');
    return {
      app,
      adminCookie: admin.cookie,
      adminId: admin.response.json().user.id as string,
      userCookie: user.cookie,
      userId: user.response.json().user.id as string,
    };
  }

  const post = (app: TestApp['app'], path: string, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: path,
      headers: headers(cookie),
      payload: { reason: 'test' },
    });

  it('gives ADMIN_EMAILS the admin role on first login', async () => {
    const { app, adminCookie } = await setup();
    expect((await me(app, adminCookie)).json().user.role).toBe('admin');
  });

  it('deactivation revokes every session at once and blocks new codes', async () => {
    const { app, adminCookie, userCookie, userId } = await setup();
    const response = await post(app, `/v1/admin/users/${userId}/deactivate`, adminCookie);
    expect(response.statusCode).toBe(200);
    expect(adminUserStatusResponseSchema.parse(response.json())).toMatchObject({
      user: { id: userId, status: 'deactivated' },
      revokedSessions: 1,
    });

    const kicked = await me(app, userCookie);
    expect(kicked.statusCode).toBe(401);
    expect(kicked.json().code).toBe('SESSION_EXPIRED');

    const blocked = await requestOtp(app, 'meera@corremadvisory.com');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('ACCOUNT_DEACTIVATED');

    const reactivated = await post(app, `/v1/admin/users/${userId}/reactivate`, adminCookie);
    expect(reactivated.json().user.status).toBe('active');
  });

  it('is admin-only', async () => {
    const { app, userCookie, adminId } = await setup();
    const anonymous = await post(app, `/v1/admin/users/${adminId}/deactivate`);
    expect(anonymous.statusCode).toBe(401);
    const forbidden = await post(app, `/v1/admin/users/${adminId}/deactivate`, userCookie);
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('FORBIDDEN');
  });

  it('refuses self-deactivation and unknown users', async () => {
    const { app, adminCookie, adminId } = await setup();
    expect((await post(app, `/v1/admin/users/${adminId}/deactivate`, adminCookie)).statusCode).toBe(
      409,
    );
    const unknown = await post(
      app,
      '/v1/admin/users/0123456789abcdef01234567/deactivate',
      adminCookie,
    );
    expect(unknown.statusCode).toBe(404);
    expect((await post(app, '/v1/admin/users/not-an-id/deactivate', adminCookie)).statusCode).toBe(
      404,
    );
  });
});

/** Production requires a VAPID pair. */
function vapidEnv() {
  const keys = generateVapidKeys();
  return { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey };
}

describe('production cookies', () => {
  it('marks the session cookie Secure', async () => {
    const sent: unknown[] = [];
    const app = await start(
      {
        NODE_ENV: 'production',
        REDIS_URL: 'redis://127.0.0.1:1',
        MONGODB_DB: 'zuvo_e2e_prod_like',
        ...vapidEnv(),
      },
      { emailDispatcher: { dispatch: async (message: unknown) => void sent.push(message) } },
    );
    await requestOtp(app, 'priya@corremadvisory.com');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const subject = (sent[0] as { subject: string }).subject;
    const code = /^(\d{6})/.exec(subject)?.[1] ?? '';
    const verified = await verifyOtp(app, 'priya@corremadvisory.com', code);
    const cookies = ([] as string[]).concat(verified.headers['set-cookie'] ?? []);
    const session = cookies.find((cookie) => cookie.includes('zuvo.session_token='));
    expect(session).toMatch(/Secure/i);
    expect(session).toMatch(/^__Secure-zuvo\.session_token=/);
  });
});
