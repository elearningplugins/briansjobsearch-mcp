/**
 * Scores the inverted run into the buckets PLAN.md Phase 4 asks for.
 *
 * The comparison is deliberately run on Google's own ground: only the boards
 * Google surfaced, and only the role it was asked for. Reading the whole
 * catalog here would inflate the MCP's side with boards Google was never given
 * a chance at, which would prove nothing.
 *
 * Every Google posting is checked twice — once inside the freshness window,
 * once over a full year — so a Google-only row can be told apart:
 *   still on the board, just older  -> a real posting the window excluded
 *   not on the board at all         -> Google is holding a posting that is gone
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards, boardFromUrl } = require('../../dist/src/core/expandBoards.js');
const { shippedCatalog } = require('../../dist/src/core/catalog.js');

const SLUG = process.argv[2] || 'swe';
const WINDOW_H = 720;
const state = JSON.parse(readFileSync(`inverted-${SLUG}.json`, 'utf8'));
// boardFromUrl reads a token from a path, and a truncated cite can hand it a
// path that is not a board at all ("Positions", "embed"). Those are dropped
// rather than counted, since a bogus board would be read as an MCP miss.
const JUNK = new Set(['positions', 'embed', 'jobs', 'job', 'careers', 'search', 'en', 'us']);
const boards = (state.google_boards ?? []).filter((b) => !JUNK.has(b.token.toLowerCase()));
const role = state.role;

// Titles are compared after normalising: Google's heading often carries a
// suffix ("... at Acme", "| Careers") the board's own title does not.
// Google decorates a result title; the board's own title is the clean one.
// Greenhouse SERPs read "Job Application for X at Acme", Workable adds
// "- Careers - Acme", and several append "| Company". Both sides run through
// this, so the normalisation only has to be consistent, not clever.
const norm = (t) => {
  let x = (t || '').toLowerCase();
  x = x.replace(/^job application for\s+/, '');
  // Cut trailing site furniture at the first separator that introduces it.
  x = x.replace(/\s*[-–—|]+\s*(careers?|jobs?|hiring|apply|job application|open positions)\b.*$/, '');
  x = x.replace(/\s+at\s+[a-z0-9 .,&'-]{2,40}$/, '');
  x = x.replace(/\s*[-–—|]+\s*$/, '');
  return x.replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
};

/**
 * Expanded one board at a time, so a posting's board is known rather than
 * re-derived. Deriving it from apply_url silently dropped every posting whose
 * URL boardFromUrl does not parse — which made a board look empty and turned
 * every Google result on it into a false "not on the board at all".
 */
const read = async (hours) => {
  const out = new Map();
  for (const b of boards) {
    const key = `${b.source}:${b.token}`;
    try {
      const r = await expandBoards({ boards: [b], roles: [role], freshness_hours: hours,
        limit: 0, include_salary: false, include_undated: true });
      out.set(key, (r.jobs ?? []).map((j) => ({ title: norm(j.title), posted_at: j.posted_at })));
    } catch { out.set(key, []); }
  }
  return out;
};

console.error(`reading ${boards.length} Google-surfaced boards for "${role}"...`);
const inWindow = await read(WINDOW_H);
const everSeen = await read(24 * 365);

const ok = new Set(boards.map((b) => `${b.source}:${b.token}`));
const gRows = state.serp.flatMap((s) => s.rows ?? []).filter((r) => ok.has(`${r.source}:${r.token}`));

/**
 * Exact title equality is the wrong instrument here and the first run proved
 * it: Google frequently shows a page title ("Software Engineer") where the
 * board carries the real one ("Software Engineer - Core Marketing Platforms").
 * Scoring those as absent blamed the board for Google's truncation.
 *
 * So a Google row counts as present when its title is a prefix/substring of a
 * posting on that same board, or vice versa. That is deliberately generous:
 * what survives it is a posting Google shows and the board genuinely lacks.
 */
const loose = (title, list) => list.some((t) => t === title || (t.length > 8 && title.length > 8 && (t.includes(title) || title.includes(t))));
const buckets = { both: [], google_only_older: [], google_only_absent: [] };
for (const g of gRows) {
  const b = `${g.source}:${g.token}`, t = norm(g.title);
  const w = (inWindow.get(b) ?? []).map((x) => x.title);
  const e = (everSeen.get(b) ?? []).map((x) => x.title);
  if (loose(t, w)) buckets.both.push(g);
  else if (loose(t, e)) buckets.google_only_older.push(g);
  else buckets.google_only_absent.push(g);
}
const mcpOnly = [];
for (const [b, list] of inWindow) {
  const gTitles = gRows.filter((r) => `${r.source}:${r.token}` === b).map((r) => norm(r.title));
  for (const j of list) if (!loose(j.title, gTitles)) mcpOnly.push(j);
}

// A board Google surfaced that the shipped catalog lacks is a contribution:
// the catalog can only reach boards it knows about.
const shipped = new Set(shippedCatalog().map((r) => `${r.source}:${r.token}`));
const novel = boards.filter((b) => !shipped.has(`${b.source}:${b.token}`));

const now = Date.now();
const fresh24 = mcpOnly.filter((j) => j.posted_at && now - Date.parse(j.posted_at) <= 864e5).length;

const summary = {
  role, google_boards: boards.length, google_postings: gRows.length,
  both: buckets.both.length,
  google_only_older_than_window: buckets.google_only_older.length,
  google_only_not_on_board: buckets.google_only_absent.length,
  mcp_only: mcpOnly.length, mcp_only_within_24h: fresh24,
  boards_google_found_that_catalog_lacks: novel.length,
};
writeFileSync(`inverted-${SLUG}-buckets.json`, JSON.stringify({ summary, buckets, novel }, null, 2));

console.log(`\nInverted run — "${role}", on the ${boards.length} boards Google itself surfaced\n`);
const line = (l, v) => console.log(`  ${l.padEnd(42)} ${String(v).padStart(5)}`);
line('Google postings resolved to a board', gRows.length);
line('  both (MCP has it, in window)', buckets.both.length);
line('  Google-only, on board but older', buckets.google_only_older.length);
line('  Google-only, not on the board at all', buckets.google_only_absent.length);
line('MCP-only (same boards, same role, in window)', mcpOnly.length);
line('  of those, posted within 24h', fresh24);
line('Boards Google found that catalog lacks', novel.length);
console.log('');
