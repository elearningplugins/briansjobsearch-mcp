/**
 * The fair version of the inverted run.
 *
 * The first pass handicapped Google twice and the numbers it produced flatter
 * this tool, so they are superseded by these:
 *
 *   1. It read one page. `num=20` is requested but Google serves 8-10 and the
 *      run never paged with `&start=`, so "Google's share" was really
 *      "Google's first page's share".
 *   2. It passed freshnessHours 0, which emits no `tbs` at all — Google
 *      searched all time and spent its ten slots on whatever ranked, which is
 *      the oldest and best-linked. 124 of 321 results were out of window, and
 *      that was the harness's fault, not Google's.
 *
 * This asks Google the question the MCP is actually asked: everything for this
 * role, on this platform, from the last 30 days — and pages until Google stops
 * giving new results.
 *
 *   node inverted-paged.mjs "Marketing Manager" mktg2 [pages]
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CdpClient, openPage } = require('../../dist/src/providers/cdp.js');
const { extractorFor } = require('../../dist/src/providers/serpExtractor.js');
const { boardFromUrl } = require('../../dist/src/core/expandBoards.js');

const ROLE = process.argv[2] || 'Marketing Manager';
const SLUG = process.argv[3] || 'mktg2';
const PAGES = Number(process.argv[4] || 5);
const OUT = `inverted-${SLUG}.json`;

const HOSTS = [
  'job-boards.greenhouse.io', 'boards.greenhouse.io', 'jobs.lever.co',
  'jobs.ashbyhq.com', 'jobs.smartrecruiters.com', 'apply.workable.com',
  'myworkdayjobs.com', 'recruitee.com', 'breezy.hr', 'jobs.jobvite.com',
];

const state = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { role: ROLE, paged: true, serp: [] };
const done = new Set(state.serp.map((s) => `${s.host}#${s.start}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = await CdpClient.connect('http://127.0.0.1:9333');
const extractor = extractorFor('google');

let stop = false;
for (const host of HOSTS) {
  if (stop) break;
  const seenHere = new Set();
  for (let p = 0; p < PAGES; p++) {
    const start = p * 10;
    if (done.has(`${host}#${start}`)) continue;
    // tbs=qdr:m — the same 30-day window the MCP is given. &start= pages.
    const url = `https://www.google.com/search?q=${encodeURIComponent(`"${ROLE}" site:${host}`)}` +
      `&num=20&tbs=qdr:m&start=${start}`;
    const page = await openPage(client, url);
    let res;
    try { res = await page.evaluate(extractor); } finally { await page.close(); }
    if (!res || res.status === 'blocked' || res.status === 'consent') {
      console.error(`BLOCKED at ${host} start=${start} — stopping, progress saved.`);
      state.serp.push({ host, start, blocked: true }); stop = true; break;
    }
    const rows = [];
    for (const h of res.results ?? []) {
      const b = boardFromUrl(h.url);
      if (b) rows.push({ title: h.title, url: h.url, source: b.source, token: b.token });
    }
    const fresh = rows.filter((r) => !seenHere.has(r.url) && seenHere.add(r.url));
    state.serp.push({ host, start, hits: (res.results ?? []).length, resolved: fresh.length, rows: fresh });
    writeFileSync(OUT, JSON.stringify(state, null, 2));
    console.error(`${host.padEnd(28)} start=${String(start).padStart(2)}  ${String((res.results ?? []).length).padStart(2)} hits, ${String(fresh.length).padStart(2)} new boards`);
    // Google stops serving more; no point paying the pacing cost for empty pages.
    if ((res.results ?? []).length === 0) break;
    await sleep(45000 + Math.random() * 25000);
  }
}
client.close();

const rows = state.serp.flatMap((s) => s.rows ?? []);
const boards = [...new Map(rows.map((r) => [`${r.source}:${r.token}`, { source: r.source, token: r.token }])).values()];
state.google_boards = boards;
state.google_postings = rows.length;
writeFileSync(OUT, JSON.stringify(state, null, 2));
console.error(`\nGoogle (qdr:m, ${PAGES} pages): ${rows.length} postings across ${boards.length} boards.`);
