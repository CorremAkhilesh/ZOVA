import { afterEach, describe, expect, it, vi } from 'vitest';
import { redisSecondaryStorage } from './secondary-storage.ts';
import { cookieUntil } from './session.ts';
import { cacheSeconds, sessionExpiry } from './session-length.ts';

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const NINETY_DAYS = 90 * 24 * 3600;
const in10Days = new Date(NOW + 10 * DAY).toISOString();

afterEach(() => {
  vi.useRealTimers();
});

describe('sessionExpiry', () => {
  it('is exactly the chosen number of days after the sign-in', () => {
    expect(sessionExpiry(30, new Date(NOW)).getTime() - NOW).toBe(30 * DAY);
    expect(sessionExpiry(1, new Date(NOW)).toISOString()).toBe('2026-12-02T10:00:00.000Z');
  });
});

describe('cacheSeconds (the Redis session cache)', () => {
  it('never keeps a cached session past its own expiry', () => {
    const cached = JSON.stringify({ session: { expiresAt: in10Days }, user: {} });
    expect(cacheSeconds(cached, NINETY_DAYS, NOW)).toBe(10 * 24 * 3600);
  });

  it('a list of sessions lives until the latest one ends', () => {
    const list = JSON.stringify([
      { token: 'a', expiresAt: NOW + 2 * DAY },
      { token: 'b', expiresAt: NOW + 10 * DAY },
    ]);
    expect(cacheSeconds(list, NINETY_DAYS, NOW)).toBe(10 * 24 * 3600);
  });

  it('keeps a shorter time, and leaves other values alone', () => {
    const cached = JSON.stringify({ session: { expiresAt: in10Days } });
    expect(cacheSeconds(cached, 60, NOW)).toBe(60);
    expect(cacheSeconds('42', 600, NOW)).toBe(600);
    expect(cacheSeconds('{"count":3}', 600, NOW)).toBe(600);
    expect(cacheSeconds('{not json', 600, NOW)).toBe(600);
  });

  it('is what the Redis storage sets', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const set = vi.fn(async () => 'OK');
    const storage = redisSecondaryStorage({ set } as never);
    await storage.set('token', JSON.stringify({ session: { expiresAt: in10Days } }), NINETY_DAYS);
    expect(set).toHaveBeenCalledWith('zuvo:ba:token', expect.any(String), 'EX', 10 * 24 * 3600);
  });
});

describe('cookieUntil (the session cookie)', () => {
  const until = new Date(NOW + 30 * DAY);

  it('ends the session cookie with its session', () => {
    const cookie = `__Secure-zuvo.session_token=abc.sig; Max-Age=${NINETY_DAYS}; Path=/; HttpOnly; Secure; SameSite=Lax`;
    const fixed = cookieUntil(cookie, until, NOW);
    expect(fixed).toContain(`Max-Age=${30 * 24 * 3600};`);
    expect(fixed).toContain('HttpOnly; Secure; SameSite=Lax');
  });

  it('moves Expires too, and adds Max-Age when it is missing', () => {
    const cookie = 'zuvo.session_token=abc; Expires=Wed, 01 Mar 2027 10:00:00 GMT; Path=/';
    const fixed = cookieUntil(cookie, until, NOW);
    expect(fixed).toContain(`Expires=${until.toUTCString()}`);
    expect(fixed).toContain(`Max-Age=${30 * 24 * 3600}`);
  });

  it('leaves other cookies alone', () => {
    const other = 'zuvo.dont_remember=1; Max-Age=999; Path=/';
    expect(cookieUntil(other, until, NOW)).toBe(other);
  });
});
