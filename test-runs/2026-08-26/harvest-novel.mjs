/**
 * Turns the boards Google surfaced into catalog entries.
 *
 * The matrix reads a SERP for board *references* and never expands the ones the
 * catalog does not already hold, so the most valuable thing each Google query
 * produces — a board nobody has catalogued — was being thrown away. Expanding a
 * board is also what records it: recordLearnedBoards fires inside expandBoards,
 * and since FINDING 12 it keeps only what the shipped export lacks.
 *
 * Every candidate is verified before it counts. A truncated cite yields tokens
 * that are really path fragments ("jobs", "apply"), and a contribution file
 * feeds the shipped catalog, so junk here becomes junk everyone downloads.
 * Reachable with at least one posting is the bar.
 *
 *   node harvest-novel.mjs [--dry-run]
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const DRY = process.argv.includes('--dry-run');
// Path fragments a lossy cite produces, never employer tokens.
const JUNK = new Set(['jobs', 'job', 'apply', 'careers', 'career', 'search', 'embed',
  'positions', 'en', 'us', 'company', 'about', 'index', 'home', 'list', 'view', 'p']);

const seen = new Map();
for (const f of readdirSync('.').filter((f) => /^cell-.*-google\.json$/.test(f))) {
  const d = JSON.parse(readFileSync(f, 'utf8'));
  for (const p of d.pages ?? []) for (const r of p.rows ?? []) {
    if (r.board) seen.set(`${r.board.source}:${r.board.token}`, r.board);
  }
}

const bySource = new Map();
for (const b of seen.values()) {
  if (!bySource.has(b.source)) bySource.set(b.source, new Set(
    (catalogBoards({ sources: [b.source], include_unclassified: true, limit: 0 }).boards ?? [])
      .map((x) => x.token.toLowerCase())));
}
const candidates = [...seen.values()].filter((b) =>
  !bySource.get(b.source).has(b.token.toLowerCase()) &&
  !JUNK.has(b.token.toLowerCase().split('/')[0].replace(/\..*$/, '')) &&
  !JUNK.has(b.token.toLowerCase().split('/').pop()));

console.error(`${seen.size} boards seen, ${candidates.length} not in the catalog and worth probing\n`);

const kept = [], rejected = [];
for (const b of candidates) {
  try {
    // Expanding is what records it. A wide window and include_undated so a
    // quiet board is judged on whether it exists, not on whether it is busy.
    const r = await expandBoards({ boards: [b], freshness_hours: 8760, limit: 0,
      include_salary: false, include_undated: true });
    const m = (r.meta?.boards ?? [])[0] ?? {};
    if (m.reachable && (m.postings ?? 0) > 0) { kept.push({ ...b, postings: m.postings }); console.error(`  keep   ${b.source}:${b.token} (${m.postings})`); }
    else { rejected.push({ ...b, reason: m.reachable ? 'no postings' : 'unreachable' }); console.error(`  drop   ${b.source}:${b.token} — ${m.reachable ? 'no postings' : 'unreachable'}`); }
  } catch (e) { rejected.push({ ...b, reason: String(e.message).slice(0, 60) }); }
}

writeFileSync('catalog/matrix-harvest.json', JSON.stringify({ kept, rejected }, null, 2));
console.error(`\n${kept.length} real boards, ${rejected.length} rejected.`);
if (DRY) process.exit(0);

// Merge into the running contribution file the promotion step reads.
const cf = 'catalog/contribution-running.json';
const prev = existsSync(cf) ? JSON.parse(readFileSync(cf, 'utf8')) : [];
const key = (r) => `${r.source}:${r.token}`;
const map = new Map(prev.map((r) => [key(r), r]));
let added = 0;
for (const b of kept) if (!map.has(key(b))) { map.set(key(b), { source: b.source, token: b.token, name: b.token }); added++; }
writeFileSync(cf, JSON.stringify([...map.values()], null, 2));
console.error(`contribution-running.json: ${prev.length} -> ${map.size} (+${added})`);
