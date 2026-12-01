import { DAY_SECONDS } from '@zuvo/protocol';

/** When a sign-in made now ends: `days` later, whatever happens meanwhile (absolute). */
export function sessionExpiry(days: number, now = new Date()): Date {
  return new Date(now.getTime() + days * DAY_SECONDS * 1000);
}

/** The latest `expiresAt` inside a value Better Auth keeps in secondary storage, if any. */
function latestExpiry(value: string): number | null {
  if (!value.startsWith('{') && !value.startsWith('[')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  // A session ({ session: { expiresAt } }) or the list of a user's sessions ([{ expiresAt }]).
  const items = Array.isArray(parsed)
    ? parsed
    : [(parsed as { session?: unknown } | null)?.session].filter(Boolean);
  const times = items
    .map((item) => new Date((item as { expiresAt?: string | number }).expiresAt ?? Number.NaN))
    .map((date) => date.getTime())
    .filter((time) => Number.isFinite(time));
  return times.length > 0 ? Math.max(...times) : null;
}

/**
 * The cache time for a value Better Auth stores: never past the session it holds. Better Auth works
 * the time out from its own (longest) session length; a sign-in's real expiry can be sooner.
 */
export function cacheSeconds(
  value: string,
  ttl: number | undefined,
  now = Date.now(),
): number | undefined {
  const expiry = latestExpiry(value);
  if (expiry === null) return ttl;
  const left = Math.max(1, Math.ceil((expiry - now) / 1000));
  return ttl && ttl > 0 ? Math.min(ttl, left) : left;
}
