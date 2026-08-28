/**
 * Scores one apples-to-apples cell: same role, same platform, same 30 days,
 * both tools run to exhaustion.
 *
 * Google's side is matched by board + title rather than URL, because a SERP no
 * longer publishes the destination (FINDING 14). Matching is loose in Google's
 * favour: a result counts as found when its title contains, or is contained
 * by, a posting on the same board. Anything left over is checked by hand.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require2 = createRequire(import.meta.url);
const { boardFromUrl } = require2('../../dist/src/core/expandBoards.js');
const SLUG = process.argv[2] || 'qa-gh';
const g = JSON.parse(readFileSync(`cell-${SLUG}-google.json`, 'utf8'));
const m = JSON.parse(readFileSync(`sweep-${SLUG}.json`, 'utf8'));

const norm = (t) => (t || '').toLowerCase()
  .replace(/^job application for\s+/, '')
  .replace(/\s*[-–—|]+\s*(careers?|jobs?|hiring|apply|job application|open positions)\b.*$/, '')
  .replace(/\s+at\s+[a-z0-9 .,&'-]{2,40}$/, '')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// boardFromUrl, not the first path segment. Workday postings live at
// tenant.wdN.myworkdayjobs.com/en-US/<site>/job/..., so a first-segment token
// is "en-us" for every board on the platform and collapses all of them into
// one — which silently destroys the per-board matching this scoring depends on.
const tokenOf = (u) => { const b = boardFromUrl(u || ''); return b ? `${b.source}:${b.token}`.toLowerCase() : ''; };
const mcpByBoard = new Map();
for (const j of m.jobs) {
  const k = tokenOf(j.apply_url);
  if (!mcpByBoard.has(k)) mcpByBoard.set(k, []);
  mcpByBoard.get(k).push(norm(j.title));
}
const loose = (t, list) => list.some((x) => x === t || (x.length > 8 && t.length > 8 && (x.includes(t) || t.includes(x))));

// URL + title: a truncated cite gives many postings the same URL, and keying
// on URL alone merges distinct jobs and undercounts Google.
const gRows = [...new Map(g.pages.flatMap((p) => p.rows ?? []).map((r) => [`${r.url}|${r.title}`, r])).values()];
const matched = [], unmatched = [];
for (const r of gRows) {
  const k = r.board ? `${r.board.source}:${r.board.token}`.toLowerCase() : '';
  (loose(norm(r.title), mcpByBoard.get(k) ?? []) ? matched : unmatched).push(r);
}

const gBoards = new Set(gRows.filter((r) => r.board).map((r) => `${r.board.source}:${r.board.token}`.toLowerCase()));
const mBoards = new Set(mcpByBoard.keys());

console.log(`\n"${g.role}" on ${g.platform}, last 30 days — both run to exhaustion\n`);
const line = (l, v) => console.log(`  ${l.padEnd(46)} ${String(v).padStart(5)}`);
line('GOOGLE  unique results (paged to empty)', gRows.length);
line('MCP     unique postings (all boards, limit 0)', m.jobs.length);
// Reachability is the cell's own validity check. FINDING 19: a rate-limited
// sweep reports boards as unreachable and returns a number that looks like an
// answer. Well below ~94% means the ratio below measures our throttling.
const reach = m.boards_read ? (m.boards_reachable / m.boards_read) * 100 : 0;
line('        boards reachable', `${m.boards_reachable}/${m.boards_read} (${reach.toFixed(1)}%)`);
if (reach < 80) console.log(`  *** SUSPECT CELL: ${reach.toFixed(1)}% reachable — likely rate-limited, ratio not trustworthy`);
line('        posted within 24h', m.within_24h);
console.log('');
line('Google results the MCP also returned', matched.length);
line('Google results the MCP did not match', unmatched.length);
line('MCP postings Google never returned', m.jobs.length - matched.length);
console.log('');
line('boards Google reached', gBoards.size);
line('boards the MCP found postings on', mBoards.size);
line('  of Google\'s boards, MCP had a posting too', [...gBoards].filter((b) => mBoards.has(b)).length);
console.log(`\n  MCP found ${(m.jobs.length / gRows.length).toFixed(1)}x what Google returned.\n`);
if (unmatched.length) {
  console.log('  unmatched Google results (verify by hand):');
  for (const r of unmatched.slice(0, 20)) console.log(`    ${(r.board?.token ?? '?').padEnd(24)} ${r.title.slice(0, 58)}`);
}
