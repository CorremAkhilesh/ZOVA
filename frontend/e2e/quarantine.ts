/**
 * Quarantined E2E tests: flaky ones whose cause is not fixed yet. They do not run in the required
 * E2E jobs; the "E2E quarantine" job runs only them and reports, without failing the pull request.
 * Each has a backlog entry (docs/backlog.md, "Flaky tests"). Fix the cause, then remove it from here.
 * docs/runbooks/ci.md → "Flaky tests and the quarantine".
 */
export interface Quarantined {
  /** Part of the test title, as Playwright matches it (`grep`). */
  title: string;
  /** The Playwright projects it is quarantined in. */
  projects: string[];
  /** What fails, and what is known about why. */
  reason: string;
  since: string;
}

export const QUARANTINE: Quarantined[] = [
  {
    title: '50 messages at once from three people, one of them offline halfway',
    projects: ['firefox'],
    reason:
      'Firefox only: once a message of the person who went offline arrived twice or not at all ' +
      '(expect toBe). The Chromium stress job (ten runs in a row) stays green.',
    since: '2026-12-01',
  },
];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The titles quarantined in one project, as one pattern; undefined when there are none. */
export function quarantinedIn(project: string): RegExp | undefined {
  const titles = QUARANTINE.filter((entry) => entry.projects.includes(project)).map((entry) =>
    escapeRegExp(entry.title),
  );
  return titles.length > 0 ? new RegExp(titles.join('|')) : undefined;
}

/**
 * A project's `grep` / `grepInvert`: the quarantine left out, or with QUARANTINE=only, nothing but
 * the quarantine (a project with none then matches nothing).
 */
export function quarantineFilter(project: string): { grep?: RegExp; grepInvert?: RegExp } {
  const pattern = quarantinedIn(project);
  if (process.env.QUARANTINE === 'only') return { grep: pattern ?? /$^/ };
  return pattern ? { grepInvert: pattern } : {};
}
