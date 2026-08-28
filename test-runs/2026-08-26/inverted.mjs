/**
 * The other direction: start from what Google surfaces, not from what the MCP
 * found. The head-to-head could only say Google struggles to reach postings we
 * already had; it could not say whether Google holds postings we miss. That is
 * the Google-only bucket PLAN.md Phase 4 asks for, and it has never been run.
 *
 * Since Google stopped publishing result URLs (FINDING 14), a SERP yields the
 * board — host plus leading path, which boardFromUrl reads exactly — and the
 * posting title from the heading. So the comparison is run at those two
 * resolutions and no finer, which is what the evidence honestly supports.
 *
 *   node inverted.mjs "Software Engineer" swe
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ChromeProvider } = require('../../dist/src/providers/chrome.js');
const { boardFromUrl } = require('../../dist/src/core/expandBoards.js');

const ROLE = process.argv[2] || 'Software Engineer';
const SLUG = process.argv[3] || 'swe';
const OUT = `inverted-${SLUG}.json`;

// One query per expandable platform, site-scoped, no date filter. These are
// the hosts whose postings the MCP can read back authoritatively.
const HOSTS = [
  'job-boards.greenhouse.io', 'boards.greenhouse.io', 'jobs.lever.co',
  'jobs.ashbyhq.com', 'jobs.smartrecruiters.com', 'apply.workable.com',
  'myworkdayjobs.com', 'recruitee.com', 'breezy.hr', 'jobs.jobvite.com',
];

const state = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { role: ROLE, serp: [] };
const asked = new Set(state.serp.map((s) => s.host));
const provider = new ChromeProvider('http://127.0.0.1:9333', 'google', 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const todo = HOSTS.filter((h) => !asked.has(h));
console.error(`${todo.length} SERP queries for "${ROLE}"\n`);

for (const [n, host] of todo.entries()) {
  const query = `"${ROLE}" site:${host}`;
  try {
    const hits = await provider.search({ query, source: host, role: ROLE, freshnessHours: 0 });
    const rows = [];
    for (const h of hits) {
      const board = boardFromUrl(h.url);
      if (board) rows.push({ title: h.title, url: h.url, source: board.source, token: board.token });
    }
    state.serp.push({ host, query, hits: hits.length, resolved: rows.length, rows });
    console.error(`${String(n + 1).padStart(2)}/${todo.length} ${host.padEnd(28)} ${hits.length} hits, ${rows.length} resolved to a board`);
  } catch (e) {
    state.serp.push({ host, query, error: String(e.message || e) });
    console.error(`${String(n + 1).padStart(2)}/${todo.length} ${host.padEnd(28)} ERROR ${e.message}`);
    if (/rate|429|blocked/i.test(String(e.message))) { console.error('BLOCKED — stopping, progress saved.'); break; }
  }
  writeFileSync(OUT, JSON.stringify(state, null, 2));
  if (n < todo.length - 1) await sleep(45000 + Math.random() * 30000);
}
provider.close();

const rows = state.serp.flatMap((s) => s.rows ?? []);
const boards = [...new Map(rows.map((r) => [`${r.source}:${r.token}`, { source: r.source, token: r.token }])).values()];
state.google_boards = boards;
state.google_postings = rows.length;
writeFileSync(OUT, JSON.stringify(state, null, 2));
console.error(`\nGoogle surfaced ${rows.length} postings across ${boards.length} distinct boards.`);
