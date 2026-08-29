/**
 * The product comparison, MCP side: one role, one platform, 30 days, at full
 * strength — every board of that platform the catalog holds.
 *
 * The earlier inverted runs restricted the MCP to boards Google had surfaced,
 * to isolate enumeration from discovery. That is a fair experiment but it is
 * not the question a user asks, which is "find me QA jobs on Greenhouse from
 * the last month". This answers that one.
 *
 * widen_roles is off: Google is given a literal quoted phrase, so matching the
 * MCP's synonym expansion against it would be scoring two different questions.
 * What widening adds is measured separately.
 *
 *   node platform-sweep.mjs greenhouse "QA Engineer" qa-gh
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const SOURCE = process.argv[2] || 'greenhouse';
const ROLE = process.argv[3] || 'QA Engineer';
const SLUG = process.argv[4] || 'qa-gh';
const WIDEN = process.argv.includes('--widen');

const page = catalogBoards({ sources: [SOURCE], include_unclassified: true, limit: 0 });
const boards = (page.boards || page.rows || []).map(({ source, token }) => ({ source, token }));
console.error(`${boards.length} ${SOURCE} boards; role "${ROLE}"; widen=${WIDEN}\n`);

const jobs = [], meta = [];
const CHUNK = 200;
const t0 = Date.now();
for (let i = 0; i < boards.length; i += CHUNK) {
  const r = await expandBoards({ boards: boards.slice(i, i + CHUNK), roles: [ROLE],
    widen_roles: WIDEN, freshness_hours: 720, limit: 0, include_salary: false });
  jobs.push(...(r.jobs ?? []));
  meta.push(...((r.meta && r.meta.boards) || []));
  const pct = Math.round(((i + CHUNK) / boards.length) * 100);
  console.error(`  ${Math.min(pct,100)}%  boards ${Math.min(i + CHUNK, boards.length)}/${boards.length}  jobs ${jobs.length}  (${Math.round((Date.now()-t0)/1000)}s)`);
}
const seen = new Set(), uniq = [];
for (const j of jobs) if (!seen.has(j.apply_url)) { seen.add(j.apply_url); uniq.push(j); }
const now = Date.now();
writeFileSync(`sweep-${SLUG}.json`, JSON.stringify({
  source: SOURCE, role: ROLE, widen: WIDEN, boards_read: meta.length,
  boards_reachable: meta.filter((b) => b.reachable).length,
  jobs: uniq, within_24h: uniq.filter((j) => j.posted_at && now - Date.parse(j.posted_at) <= 864e5).length,
}, null, 2));
console.error(`\nMCP: ${uniq.length} unique "${ROLE}" postings on ${SOURCE} in 30 days, from ${meta.length} boards.`);
