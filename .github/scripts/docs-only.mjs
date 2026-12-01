// Prints `docs_only=true` when a pull request changes only documentation (Markdown files, docs/),
// so the E2E shards can be skipped; `docs_only=false` otherwise, and for anything but a pull request.
//   BASE=<base sha> EVENT=<github.event_name> node .github/scripts/docs-only.mjs
import { execFileSync } from 'node:child_process';

const isDoc = (path) => /\.md$/i.test(path) || path.startsWith('docs/');

const { BASE, EVENT } = process.env;
let docsOnly = false;
if (EVENT === 'pull_request' && BASE) {
  const out = execFileSync('git', ['diff', '--name-only', `${BASE}...HEAD`], { encoding: 'utf8' });
  const files = out.split('\n').filter(Boolean);
  docsOnly = files.length > 0 && files.every(isDoc);
  process.stderr.write(`${files.length} changed file(s); docs only: ${docsOnly}\n`);
}
process.stdout.write(`docs_only=${docsOnly}\n`);
