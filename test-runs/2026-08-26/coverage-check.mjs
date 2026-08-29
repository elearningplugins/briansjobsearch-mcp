/**
 * Refuses to call a role's Phase 1 complete unless it actually is.
 *
 * The QA and Software Engineer sets were reported as finished while the catalog
 * leg had never run: 152 boards read of 15,524 the catalog offered, 1% coverage,
 * and nothing in the output said so. 534 jobs and 697 jobs look like a working
 * search. Three postings the operator named by hand were all missing, all on
 * boards the catalog was holding the whole time.
 *
 * So completeness is asserted here, out loud, and the numbers are printed
 * whether they pass or fail. Exit 1 means the role is not done, whatever the
 * job count says.
 *
 *   node coverage-check.mjs <role>
 */
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const role = process.argv[2];
const dir = new URL('./mcp/', import.meta.url).pathname;
const read = (f) => (existsSync(dir + f) ? JSON.parse(readFileSync(dir + f, 'utf8')) : null);

const search = read(`${role}.json`);
const catalog = read(`${role}-catalog.json`);
const failures = [];
const line = (label, value) => console.log(`  ${label.padEnd(34)} ${value}`);

console.log(`\nCoverage — ${role}\n`);

// Leg 1: search.
if (!search || !search.jobs?.length) failures.push('search leg produced nothing');
line('search leg: boards read', search ? new Set(search.boards.map((b) => `${b.source}:${b.token}`)).size : 0);
line('search leg: jobs', search ? search.jobs.length : 0);

// Leg 2: catalog. This is the one that was skipped, so it is checked hardest.
const slice = catalogBoards({ include_unclassified: true, limit: 1, offset: 0 });
const offered = slice.total;
const readBoards = catalog ? catalog.boards_read : 0;
line('catalog leg: boards read', `${readBoards} of ${offered}`);
line('catalog leg: coverage', offered ? `${((readBoards / offered) * 100).toFixed(1)}%` : 'n/a');
line('catalog leg: jobs', catalog ? catalog.jobs.length : 0);

if (!catalog) failures.push('catalog leg never ran — the leg that does not depend on search ranking');
else if (readBoards < offered) failures.push(`catalog leg incomplete: ${offered - readBoards} boards unread`);

// A truncated call is a short answer wearing a complete one's clothes.
for (const [name, set] of [['search', search], ['catalog', catalog]]) {
  const truncated = (set?.warnings ?? []).filter((w) => w.startsWith('Truncated'));
  if (truncated.length) failures.push(`${name} leg has ${truncated.length} truncated call(s) — jobs were dropped unseen`);
}

// Known-good postings that must appear. Add every miss found by hand; a fix is
// not proven by the bug going quiet, only by the posting coming back.
const CANARIES = [
  { role: 'qa', url: 'job-boards.greenhouse.io/wedgewoodpharmacy', what: 'Wedgewood Pharmacy — QA Software Engineer, Salesforce' },
  { role: 'qa', url: 'job-boards.greenhouse.io/nortal', what: 'Nortal — Lead AEM QA Automation Engineer' },
  { role: 'qa', url: 'jobs.ashbyhq.com/deepgram', what: 'Deepgram — Software Test Engineer' },
];
const all = [...(search?.jobs ?? []), ...(catalog?.jobs ?? [])];
for (const c of CANARIES.filter((c) => c.role === role)) {
  const found = all.some((j) => (j.apply_url || '').includes(c.url));
  line(`canary: ${c.what.slice(0, 26)}`, found ? 'found' : 'MISSING');
  if (!found) failures.push(`canary missing: ${c.what}`);
}

console.log('');
if (failures.length) {
  console.log(`INCOMPLETE — ${role} is not done:`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log('');
  process.exit(1);
}
console.log(`COMPLETE — ${role}: both legs ran, full catalog coverage, no truncation, canaries present.\n`);
