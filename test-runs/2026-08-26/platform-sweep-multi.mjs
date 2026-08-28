/**
 * One platform, one pass, every role — with backoff when the platform says no.
 *
 * Sweeping a platform once per role reads the same boards four times for four
 * answers that all come from the same fetch. expandBoards filters by role after
 * it has the board in memory, and titleMatches is exported, so one pass with no
 * role filter plus local filtering gives identical results for a quarter of the
 * requests. On this matrix that is ~184k board reads down to ~46k.
 *
 * The backoff is the other half. FINDING 19: a full-platform sweep tripped
 * Workable's rate limit and came back 12.5% reachable, and the fix in the tool
 * makes that *visible* rather than making it stop happening. So the harness has
 * to be the polite one — smaller chunks, a pause between them, and a real stand
 * down when a chunk reports throttling.
 *
 *   node platform-sweep-multi.mjs greenhouse "QA Engineer:qa;Data Analyst:data"
 */
import { writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards, titleMatches } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const SOURCE = process.argv[2];
const ROLES = (process.argv[3] || '').split(';').filter(Boolean)
  .map((r) => { const [name, slug] = r.split(':'); return { name, slug }; });
const CHUNK = Number(process.env.SWEEP_CHUNK || 100);
const GAP_MS = Number(process.env.SWEEP_GAP_MS || 1200);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = catalogBoards({ sources: [SOURCE], include_unclassified: true, limit: 0 });
const boards = (page.boards || page.rows || []).map(({ source, token }) => ({ source, token }));
console.error(`${SOURCE}: ${boards.length} boards, ${ROLES.length} roles, one pass`);

const all = [], meta = [];
let throttleEvents = 0, gap = GAP_MS;
for (let i = 0; i < boards.length; i += CHUNK) {
  const batch = boards.slice(i, i + CHUNK);
  for (let attempt = 0; attempt < 2; attempt++) {
    // No roles: take the whole board and filter locally, once, for every role.
    const r = await expandBoards({ boards: batch, freshness_hours: 720, limit: 0,
      include_salary: false });
    const throttled = (r.warnings ?? []).some((w) => w.includes('rate-limited'));
    if (throttled && attempt === 0) {
      throttleEvents++;
      gap = Math.min(gap * 2, 30_000);
      console.error(`  throttled at ${i}; standing down 60s, gap now ${gap}ms`);
      await sleep(60_000);
      continue;   // one retry, at the slower pace
    }
    all.push(...(r.jobs ?? []));
    meta.push(...((r.meta && r.meta.boards) || []));
    if (throttled) console.error(`  still throttled at ${i} after backoff — this slice is short`);
    break;
  }
  if ((i / CHUNK) % 10 === 0) {
    console.error(`  ${Math.min(i + CHUNK, boards.length)}/${boards.length} boards, ${all.length} postings`);
  }
  await sleep(gap);
}

const seen = new Set(), uniq = [];
for (const j of all) if (!seen.has(j.apply_url)) { seen.add(j.apply_url); uniq.push(j); }
const reachable = meta.filter((b) => b.reachable).length;
const now = Date.now();

for (const role of ROLES) {
  // The tool's own matcher, so the local filter and a role-filtered call cannot drift.
  const jobs = uniq.filter((j) => titleMatches(j.title, [role.name]));
  writeFileSync(`sweep-${role.slug}-${SOURCE}.json`, JSON.stringify({
    source: SOURCE, role: role.name, widen: false,
    boards_read: meta.length, boards_reachable: reachable,
    throttle_events: throttleEvents,
    jobs, within_24h: jobs.filter((j) => j.posted_at && now - Date.parse(j.posted_at) <= 864e5).length,
  }, null, 2));
  console.error(`  ${role.name}: ${jobs.length} postings`);
}
console.error(`${SOURCE} done — ${reachable}/${meta.length} reachable (${((reachable / meta.length) * 100).toFixed(1)}%), ${throttleEvents} throttle event(s)\n`);
