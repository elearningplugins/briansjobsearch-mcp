/**
 * One cell of the apples-to-apples comparison, Google side.
 *
 * One role, one platform, one window — the same question the MCP is given, and
 * paged until Google runs out rather than stopping at the first screen. Both
 * halves must be the same question or the comparison means nothing, which the
 * earlier multi-platform runs were not.
 *
 *   node cell-google.mjs "QA Engineer" greenhouse qa-gh
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CdpClient, openPage } = require('../../dist/src/providers/cdp.js');
const { extractorFor } = require('../../dist/src/providers/serpExtractor.js');
const { boardFromUrl } = require('../../dist/src/core/expandBoards.js');
const { getSource } = require('../../dist/src/core/sources.js');

const ROLE = process.argv[2] || 'QA Engineer';
const PLATFORM = process.argv[3] || 'greenhouse';
const SLUG = process.argv[4] || 'qa-gh';
// Pages until Google stops, not until we get bored. An 8-page cap truncated
// three of the first four cells: they were still returning 9-10 results at
// start=70, so the run measured the cap and called it Google's answer.
const MAX_PAGES = Number(process.argv[5] || 40);

// BJS's own site clause for this platform, not a hand-written host list — the
// point of the comparison is to ask Google the question BJS asks. Some clauses
// are OR-groups (recruitee, zoho, trakstar) and some carry negative terms
// (lever's -jobgether); both come along verbatim.
const src = getSource(PLATFORM);
if (!src) { console.error(`unknown platform ${PLATFORM}`); process.exit(2); }
const CLAUSE = [src.siteClause, ...(src.extraTerms ?? [])].join(' ');

const OUT = `cell-${SLUG}-google.json`;
const state = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8'))
  : { role: ROLE, platform: PLATFORM, window_days: 30, pages: [] };

const done = new Set(state.pages.map((p) => `${p.host}#${p.start}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = await CdpClient.connect('http://127.0.0.1:9333');
const extractor = extractorFor('google');

const host = PLATFORM;
{
  for (let p = 0; p < MAX_PAGES; p++) {
    const start = p * 10;
    if (done.has(`${host}#${start}`)) continue;
    const url = `https://www.google.com/search?q=${encodeURIComponent(`"${ROLE}" ${CLAUSE}`)}&num=20&tbs=qdr:m&start=${start}`;
    const page = await openPage(client, url);
    let res; try { res = await page.evaluate(extractor); } finally { await page.close(); }
    if (!res || res.status === 'blocked' || res.status === 'consent') {
      console.error(`BLOCKED at ${host} start=${start} — progress saved.`);
      state.pages.push({ host, start, blocked: true }); break;
    }
    const rows = (res.results ?? []).map((h) => ({ title: h.title, url: h.url, board: boardFromUrl(h.url) }));
    state.pages.push({ host, start, hits: rows.length, rows });
    writeFileSync(OUT, JSON.stringify(state, null, 2));
    console.error(`${host.padEnd(26)} page ${p + 1}  ${String(rows.length).padStart(2)} results  (running total ${state.pages.reduce((n, x) => n + (x.hits ?? 0), 0)})`);
    if (rows.length === 0) break;   // Google has no more to give for this host.
    // Google serves a shrinking tail before it stops; two thin pages in a row
    // is the end in practice, and paging on costs a minute each for nothing.
    const prev = state.pages[state.pages.length - 2];
    if (rows.length < 3 && (prev?.hits ?? 99) < 3) break;
    await sleep(45000 + Math.random() * 25000);
  }
}
client.close();

const all = state.pages.flatMap((p) => p.rows ?? []);
/**
 * Keyed by URL *and* title, because the URL alone is lossy.
 *
 * Since Google stopped publishing destinations (FINDING 14) the extractor
 * rebuilds a URL from the result's <cite>, which truncates: three different
 * Roblox postings all come back as job-boards.greenhouse.io/roblox/jobs.
 * Deduplicating on URL merged them into one and undercounted Google by 25% on
 * the first Software Engineer cell — 54 where the honest figure was 73.
 */
const uniq = [...new Map(all.map((r) => [`${r.url}|${r.title}`, r])).values()];
state.results_total = all.length;
state.results_unique = uniq.length;
state.boards = [...new Map(all.filter((r) => r.board).map((r) => [`${r.board.source}:${r.board.token}`, r.board])).values()];
writeFileSync(OUT, JSON.stringify(state, null, 2));
console.error(`\nGOOGLE  "${ROLE}" on ${PLATFORM}, last 30 days: ${uniq.length} unique results across ${state.boards.length} boards.`);
