# CI runbook

Two workflows:

- [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml): the fast CI that pull requests wait
  for and that the deploy runs on the exact `main` commit. Quality, unit and integration tests,
  build, security, the production stack and **Chromium** E2E.
- [`.github/workflows/e2e-full.yml`](../../.github/workflows/e2e-full.yml): the full browser
  matrix (Firefox, WebKit, the Pixel 7 viewport, the dev proxy). It runs after every merge into
  `main`, every night at 02:15 IST, on demand, and on pull requests that change it. It is **not** a
  required check and does not gate the deploy. A failure on `main` or at night opens (or comments
  on) one issue labelled **`ci-full`**.

A newer push to the same branch cancels the run that is still going.

CI uses **no secrets**. It never connects to MongoDB Atlas, the real SMTP server or the VPS. Every
value is fake and local to the runner, and `NODE_ENV=test`.

## What runs when

| Trigger                                 | Workflow                    | E2E                                                                             | Target time |
| --------------------------------------- | --------------------------- | ------------------------------------------------------------------------------- | ----------- |
| pull request into `main`, push to `dev` | `ci.yml`                    | Chromium × 3 (skipped when only Markdown or `docs/` changed)                    | ≈ 10–15 min |
| deploy (merge into `main`)              | `ci.yml` (via `deploy.yml`) | Chromium × 3                                                                    | ≈ 10–15 min |
| merge into `main`                       | `e2e-full.yml`              | Firefox × 3, WebKit × 3, mobile × 2, dev-proxy × 3 (Chromium ran in the deploy) | ≈ 15 min    |
| every night, manual run                 | `e2e-full.yml`              | everything above plus Chromium × 3                                              | ≈ 15 min    |

The shard list comes from [`.github/scripts/e2e-matrix.mjs`](../../.github/scripts/e2e-matrix.mjs)
(`node .github/scripts/e2e-matrix.mjs <chromium|extra|all>`). Change shard counts there; aim for
about 5 minutes of tests per shard. Whether a pull request is docs-only comes from
[`.github/scripts/docs-only.mjs`](../../.github/scripts/docs-only.mjs) (every changed file ends in
`.md` or is under `docs/`).

Before the split (Dec 2026, last 60 runs): pull request wall time median 9.7 min but p90 34 min,
because Firefox and WebKit jobs waited up to 23 min on `apt` while installing system libraries.

## Infrastructure safeguards

- **Runner image pinned:** `ubuntu-24.04` everywhere, never `ubuntu-latest`, so an image switch is a
  deliberate change here.
- **Timeouts:** every job has one (5–25 min), and every install is time-boxed: a stalled mirror
  costs minutes, not the job.
- **Retries for network steps** through [`.github/scripts/retry.sh`](../../.github/scripts/retry.sh)
  (`retry.sh <attempts> <seconds per attempt> <command>`): `pnpm install`, `pnpm audit`, the
  Playwright browser and its system libraries (2 tries), the Redis image pull, and the gitleaks
  download (`curl --retry`).
- **Browsers and system packages cached:** [`.github/actions/e2e-setup`](../../.github/actions/e2e-setup/action.yml)
  restores the browser (one cache per browser and Playwright version) and, for Firefox and WebKit,
  the `.deb` files of their system libraries, so `playwright install-deps` installs without
  downloading. apt gets 30 s timeouts and 3 retries (`/etc/apt/apt.conf.d/90-zuvo-ci`) instead of
  waiting forever.

## Flaky tests and the quarantine

- A test that fails and then passes on the same commit is **flaky**: find the cause and fix it
  (a fixed sleep instead of waiting for a state, state shared between tests, an overlay or toast in
  the way, a clock edge). Retries stay at 1.
- When the cause cannot be fixed at once, **quarantine** the test in
  [`frontend/e2e/quarantine.ts`](../../frontend/e2e/quarantine.ts): its title, the projects it is
  flaky in, what fails and since when, plus an entry under "CI: flaky tests" in
  [`docs/backlog.md`](../backlog.md). The required E2E jobs leave it out (`grepInvert`). The
  non-required **E2E quarantine** jobs run only those tests (`QUARANTINE=only`, five times in the
  full matrix, no retries) and report how often they still fail. Remove the entry once it is fixed.
- To see the quarantine locally: `QUARANTINE=only CI=1 pnpm exec playwright test --project firefox`.

## Jobs

All jobs share [`.github/actions/setup`](../../.github/actions/setup/action.yml). It installs Node
from `.nvmrc` and pnpm from `packageManager`, restores the pnpm store and Turborepo caches, and runs
`pnpm install --frozen-lockfile`.

| Job (check name)                                          | What it does                                                                                                                                                                                                                                                                          | Fails when                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Quality (Biome + typecheck)**                           | `pnpm lint` (Biome lint + format) and `pnpm typecheck` (TypeScript 7, including the service worker config)                                                                                                                                                                            | any lint/format issue or type error                                      |
| **Backend + shared tests (coverage ≥ 80%)**               | Starts Redis 8 (password, `noeviction`, health-checked) and sets `REDIS_TEST_URL`, so the Redis integration tests that are skipped locally **run here**. Runs the shared-package tests, then backend tests with coverage on `mongodb-memory-server` (binary cached)                   | a test fails, or coverage < 80% (lines, branches, functions, statements) |
| **Frontend tests (coverage ≥ 70%)**                       | Vitest unit, component and axe accessibility tests with coverage                                                                                                                                                                                                                      | a test fails, or coverage < 70%                                          |
| **Build + bundle budget**                                 | `pnpm build` (production) for every package, `pnpm --filter @zuvo/frontend size`, then uploads `frontend/dist` + `backend/dist` as the `app-build` artifact and plans the E2E shards                                                                                                  | build error, or main bundle > 200 KB gzip                                |
| **E2E &lt;suite&gt; &lt;i&gt;/&lt;n&gt;** (one per shard) | Downloads `app-build` (no rebuild), restores the cached browser it needs (one cache per browser and Playwright version), starts the in-memory test API and `vite preview` (or the Vite dev server for dev-proxy), runs `playwright test --project … --shard i/n`                      | any test fails after its one retry                                       |
| **E2E**                                                   | Merges the shards' blob reports into one HTML report (`playwright-report` artifact), then passes only if every shard passed. **This is the E2E check to require.**                                                                                                                    | any shard failed, was cancelled or did not run                           |
| **Sync stress (x10, Chromium)**                           | Runs `e2e/sync-stress.spec.ts` (three people, 50 messages at once, one goes offline and back) ten times in a row with no retries, on dev pushes and pull requests (skipped on `main`: the PR already ran it on the same code). Not a required check, but merge only when it is green. | the test fails in any of the ten runs                                    |
| **Security (audit + secret scan)**                        | `pnpm audit --audit-level high` and a [gitleaks](https://github.com/gitleaks/gitleaks) scan of the **full git history**                                                                                                                                                               | a high/critical advisory, or a leaked secret                             |

Redis is started with `docker run` instead of a `services:` container because service containers
cannot pass arguments to `redis-server` (password, eviction policy).

### E2E settings

- **Retries: 1** in both Playwright configs. A test that needs more is flaky: fix the cause.
- **Workers:** 2 per shard in `playwright.config.ts` (each test drives 2–3 browsers, beside the
  test API and `vite preview`, on a 4-vCPU runner); 1 in `playwright.dev.config.ts` (the dev server
  compiles on first use). Both are `fullyParallel`, so shards split the suite test by test.
- **Accounts:** most tests sign people up through the API (`signUpByApi` in `e2e/helpers.ts`:
  the same calls the sign-up screens make), which takes a fraction of the time of the screens.
  `auth.spec.ts`, the profile test, the smoke test and the PWA tests still go through the screens.
- **No waiting for clocks:** test-only hooks make server timers due now — `POST
  /v1/test/expire-messages` (disappearing messages) and `POST /v1/test/run-scheduled` (scheduled
  messages). Both exist only with `NODE_ENV=test`; the timers themselves have backend tests.
- **Sent before acted on:** a message has no menu until the server has accepted it. Use
  `expectSent()` / `messageMenu()` from `e2e/chat-helpers.ts` before right-clicking a message or
  leaving the page.

## Debugging a failure

1. Open the run: **Actions → CI → the failed run → the red job → the red step**. For E2E, the red
   shard job says which test failed (annotations), and the **E2E** job is red too.
2. Reproduce locally with the same command:

   | Job           | Local command                                                                                                                                   |
   | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
   | quality       | `pnpm lint` · `pnpm typecheck` (`pnpm format` fixes formatting)                                                                                 |
   | test-backend  | `pnpm --filter @zuvo/backend test:coverage` (set `REDIS_TEST_URL` in `backend/.env`)                                                            |
   | test-frontend | `pnpm --filter @zuvo/frontend test:coverage`                                                                                                    |
   | E2E shard     | `pnpm --filter @zuvo/frontend build`, then in `frontend/`: `CI=1 pnpm exec playwright test --project chromium --shard 2/3` (as in the job name) |
   | one E2E test  | `CI=1 pnpm exec playwright test --project firefox -g "profile photo" --repeat-each 5`                                                           |
   | dev-proxy     | `CI=1 pnpm exec playwright test -c playwright.dev.config.ts --shard 1/3`                                                                        |
   | build         | `pnpm build` · `pnpm --filter @zuvo/frontend size`                                                                                              |
   | security      | `pnpm audit --audit-level high`                                                                                                                 |

   `CI=1` turns on the Firefox, WebKit and mobile projects, one retry and the blob reporter. On the
   shared machine pick free ports: `E2E_API_PORT`/`E2E_WEB_PORT` (and `E2E_DEV_API_PORT`/
   `E2E_DEV_WEB_PORT` for dev-proxy).

3. **E2E report:** every run with E2E uploads **`playwright-report`** (from the **E2E** job): one
   HTML report for all shards and browsers, with the traces, screenshots and retries of failed
   tests. Download it from the run's **Artifacts**, unzip it, and run
   `pnpm --filter @zuvo/frontend exec playwright show-report <folder>`. Filter by project
   (`project:webkit`) or by status (`s:flaky`) at the top. To open one trace:
   `pnpm --filter @zuvo/frontend exec playwright show-trace trace.zip`. Each shard's raw blob report
   is the `blob-report-<suite>-<i>` artifact; to merge some yourself:
   `pnpm exec playwright merge-reports --reporter html <folder with the .zip files>`.
4. **Coverage:** `coverage-backend` and `coverage-frontend` artifacts contain the HTML report
   (`index.html`).
5. **Audit failure:** run `pnpm audit` and update the affected package. If no fix exists, add a
   `pnpm.overrides` entry and explain why in the PR.
6. **Gitleaks failure:** remove the secret, **rotate it** (it is already in git history), and ask
   before rewriting history.

## Re-running

- **One shard:** open the run, click the red shard job (for example **E2E webkit 2/3**), then
  **Re-run this job** (top right). Then re-run the **E2E** job as well, so the merged report and the
  required check pick up the new result (or use **Re-run failed jobs**, which re-runs both).
- **Re-run failed jobs:** run page → **Re-run jobs → Re-run failed jobs**. Use this for flaky
  infrastructure; flaky tests must be fixed.
- **Fresh run without a push:** **Actions → CI → Run workflow** (choose the branch) for the fast
  CI, or **Actions → E2E full matrix → Run workflow** for every browser.
- **Stale cache:** the MongoDB binary cache is keyed on `pnpm-lock.yaml`, each browser cache on the
  Playwright version. To clear one, go to **Actions → Caches** and delete the entry.

## Branch protection

Set in **Settings → Rules → Rulesets** (applied in Step 21 through the API and read back):
`main: pull request + CI` and `dev: no force push or deletion`. Only the owner changes these.
Rulesets rather than classic branch protection, so the admin bypass can be limited to pull requests:
the owner can still merge a pull request (also past a stuck check), but nobody can force-push or
delete `main`, not even an admin.

### `main`

- **Require a pull request before merging** (from `dev`; merge commits, as in the README), with
  **0 required approvals** (one developer). Bypass: repository admins, **pull requests only**.
- **Require status checks to pass**, with **Require branches to be up to date before merging**.
  Required checks (exact job names):
  - `Quality (Biome + typecheck)`
  - `Backend + shared tests (coverage ≥ 80%)`
  - `Frontend tests (coverage ≥ 70%)`
  - `Build + bundle budget`
  - `E2E`
  - `Security (audit + secret scan)`
  - `Production stack (Docker)` (added after Step 21, so a broken production stack also blocks
    merging)

  Require **`E2E`**, not the shard jobs (`E2E chromium 1/3`, …): the shard list changes with the
  trigger and with shard counts, while `E2E` is always there and only passes when every shard
  passed (or none had to run, for a docs-only pull request). Since Dec 2026 it covers Chromium
  only. **Not required:** `What changed`, `Sync stress (x10, Chromium)`, `E2E quarantine (not
  required)`, and everything in the `E2E full matrix` workflow. A check appears in the picker only after it has run once, so open the first pull request
  (or start a manual run) before choosing them. If a job is renamed, update this list and the
  ruleset in the same change.
- **Block force pushes** and **restrict deletions**.
- Optional: **Require conversation resolution before merging**.
### `dev`

- **Restrict deletions** and **block force pushes**. No pull request is required: work is pushed
  to `dev` directly, and every push runs CI.

## Production stack and deploy

- **`Production stack (Docker)`** (`deploy/ci/*.sh`): runs `setup-env.sh` with fake secrets, checks
  the compose file and the `correm-deploy` port guard, builds both images (`NODE_ENV=production`),
  `up -d --wait` like the server, checks `/v1/ready`, that `/v1/health` and the web bundle name the
  commit being tested (and the image holds no `.git`), the app shell, that test routes are absent,
  the index sync and the pre-deploy dump, deploys a second time, puts the real Nginx site file in
  front (`nginx:1.24`, self-signed certificate: HTTP/2, headers, cache rules, WebSocket upgrade), and
  runs the daily backup, a restore test and a real restore.
- **`deploy.yml`** (push to `main`, or a manual run on `main`): calls `ci.yml` on the same commit
  (`workflow_call`), then the `Deploy to production` job (environment `production`) runs
  `sudo -n /usr/local/bin/correm-deploy zuvo <sha>` over SSH and checks
  `https://teamchat.corremadvisory.com/v1/ready`, then that `/v1/health` names the deployed commit.
  Without all five `VPS_*` secrets it skips green with a
  notice. Server side: `docs/runbooks/first-deploy.md`.
