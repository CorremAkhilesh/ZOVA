// Prints the Playwright projects that have quarantined tests (frontend/e2e/quarantine.ts), for the
// "E2E quarantine" jobs: `projects=<json array>`, optionally only those in a given list.
//   node .github/scripts/quarantine-projects.mjs [chromium,firefox,...]
import { QUARANTINE } from '../../frontend/e2e/quarantine.ts';

const allowed = process.argv[2]?.split(',').filter(Boolean);
const projects = [...new Set(QUARANTINE.flatMap((entry) => entry.projects))].filter(
  (project) => !allowed || allowed.includes(project),
);
process.stdout.write(`projects=${JSON.stringify(projects)}\n`);
process.stdout.write(`any=${projects.length > 0}\n`);
