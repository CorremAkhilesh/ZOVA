// Prints the E2E shard matrix for GitHub Actions as `matrix=<json>` (append it to $GITHUB_OUTPUT).
//   chromium → pull requests, dev pushes and the deploy's CI (ci.yml): Chromium only, fast.
//   extra    → after a merge into main (e2e-full.yml): every other browser and the dev proxy.
//   all      → nightly and manual full runs (e2e-full.yml): everything.
// Shard counts keep each job near 5 minutes of tests (docs/runbooks/ci.md).
//   node .github/scripts/e2e-matrix.mjs <chromium|extra|all>

const MAIN = 'playwright.config.ts';
const DEV = 'playwright.dev.config.ts';

/** name: job label · project: Playwright project · browser: what `playwright install` needs. */
const SUITES = [
  { name: 'chromium', project: 'chromium', browser: 'chromium', config: MAIN, shards: 3 },
  { name: 'firefox', project: 'firefox', browser: 'firefox', config: MAIN, shards: 3 },
  { name: 'webkit', project: 'webkit', browser: 'webkit', config: MAIN, shards: 3 },
  { name: 'mobile', project: 'mobile', browser: 'chromium', config: MAIN, shards: 2 },
  { name: 'dev-proxy', project: 'dev-chromium', browser: 'chromium', config: DEV, shards: 3 },
];

const PICK = {
  chromium: (suite) => suite.name === 'chromium',
  extra: (suite) => suite.name !== 'chromium',
  all: () => true,
};

const which = process.argv[2];
if (!(which in PICK)) {
  process.stderr.write(`usage: e2e-matrix.mjs <${Object.keys(PICK).join('|')}>\n`);
  process.exit(2);
}

const include = SUITES.filter(PICK[which]).flatMap(({ shards, ...suite }) =>
  Array.from({ length: shards }, (_, index) => ({
    name: suite.name,
    project: suite.project,
    browser: suite.browser,
    config: suite.config,
    shard: index + 1,
    total: shards,
  })),
);

process.stdout.write(`matrix=${JSON.stringify({ include })}\n`);
