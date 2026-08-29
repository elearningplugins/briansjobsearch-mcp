import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');
const { readLearned, learnedContribution } = require('../../dist/src/core/learnedBoards.js');
const { shippedCatalog } = require('../../dist/src/core/catalog.js');

const role = process.argv[2];
const roles = JSON.parse(process.argv[3]);
const sources = JSON.parse(process.argv[4] || '[]');
// 0 = every board the slice offers, which is what the coverage gate requires.
const maxBoards = Number(process.argv[5] || 0) || Infinity;

// No country or industry filter: filtering on either drops every unclassified
// board, which is the bug PR #20 opens with, reintroduced by the caller. The
// denominator coverage-check.mjs measures against is the unfiltered catalog.
const boards = [];
let offset = 0, sliceTotal = 0;
while (boards.length < maxBoards) {
  const page = catalogBoards({ ...(sources.length ? { sources } : {}), include_unclassified: true, limit: 200, offset });
  const rows = page.boards || page.rows || [];
  sliceTotal = page.total;
  if (!rows.length) break;
  boards.push(...rows.map(({ source, token }) => ({ source, token })));
  offset = page.next_offset ?? offset + rows.length;
  if (offset >= page.total) break;
}
const slice = { total: sliceTotal };
console.error(`catalog slice: ${boards.length} boards of ${sliceTotal} total`);

const jobs = [], touched = [];
// Measured: 50 boards/call costs 473ms per board, 200 costs 165ms. The per-call
// overhead amortises, so the batch size is worth 3x on a full-catalog read.
const CHUNK = 200;
for (let i = 0; i < boards.length; i += CHUNK) {
  const batch = boards.slice(i, i + CHUNK);
  try {
    const r = await expandBoards({ boards: batch, roles, freshness_hours: 744, limit: 0, include_salary: false });
    jobs.push(...(r.jobs || []));
    touched.push(...((r.meta && r.meta.boards) || []));
    if (r.meta?.fresh > (r.jobs || []).length) console.error(`  !! batch ${i / CHUNK + 1} truncated: ${r.meta.fresh} fresh, ${r.jobs.length} returned`);
    console.error(`batch ${i / CHUNK + 1}/${Math.ceil(boards.length / CHUNK)}: +${(r.jobs || []).length} jobs (total ${jobs.length})`);
  } catch (e) { console.error(`batch ${i / CHUNK + 1} failed: ${e.message}`); }
}
const seen = new Set(), uniq = [];
for (const j of jobs) if (!seen.has(j.apply_url)) { seen.add(j.apply_url); uniq.push(j); }
writeFileSync(`mcp/${role}-catalog.json`, JSON.stringify({ role, roles, sources, boards_read: touched.length, slice_total: slice.total, jobs: uniq }, null, 2));

const contrib = learnedContribution(readLearned(), shippedCatalog());
const cf = 'catalog/contribution-running.json';
const prev = existsSync(cf) ? JSON.parse(readFileSync(cf, 'utf8')) : [];
const key = r => `${r.source}:${r.token}`;
const map = new Map(prev.map(r => [key(r), r]));
for (const r of contrib) map.set(key(r), r);
writeFileSync(cf, JSON.stringify([...map.values()], null, 2));
console.error(`TOTAL ${uniq.length} unique jobs from ${touched.length} boards | contribution ${map.size}`);
