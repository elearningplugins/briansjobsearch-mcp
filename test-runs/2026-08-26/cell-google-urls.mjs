/**
 * Google's side of the comparison, at posting-URL resolution.
 *
 * The board+title version this replaces could only ask "did Google return
 * something on this board with roughly this title". The real question is
 * whether Google found *this posting*, and it turns out that is answerable:
 * following the /goto redirect lands on the destination, posting id intact.
 *
 * Two things that only show up once you follow it:
 *
 *   1. Google very often resolves to the employer's own careers domain rather
 *      than the ATS — careers.upstart.com, careers.roblox.com — for a posting
 *      that is Greenhouse-backed. Board+title matching scored every one of
 *      those as a Google-only miss, and boardFromUrl cannot read a board out of
 *      them at all.
 *   2. Those URLs carry the ATS posting id in a query parameter: gh_jid for
 *      Greenhouse, lever-id and others elsewhere. That is a real join key, so
 *      the comparison can be identity rather than string similarity.
 *
 *   node cell-google-urls.mjs "QA Engineer" greenhouse qa-greenhouse
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CdpClient, openPage } = require('../../dist/src/providers/cdp.js');
const { extractorFor } = require('../../dist/src/providers/serpExtractor.js');
const { getSource } = require('../../dist/src/core/sources.js');

const ROLE = process.argv[2];
const PLATFORM = process.argv[3];
const SLUG = process.argv[4];
const MAX_PAGES = Number(process.argv[5] || 40);
const OUT = `cellu-${SLUG}-google.json`;

const src = getSource(PLATFORM);
if (!src) { console.error(`unknown platform ${PLATFORM}`); process.exit(2); }
const CLAUSE = [src.siteClause, ...(src.extraTerms ?? [])].join(' ');

const state = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8'))
  : { role: ROLE, platform: PLATFORM, window_days: 30, pages: [], resolved: [] };
const seenPage = new Set(state.pages.map((p) => p.start));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = await CdpClient.connect('http://127.0.0.1:9333');

// Keep the raw href: the cite is lossy and the href is what can be followed.
const grab = `(function(){
  return [...document.querySelectorAll('a[href]:has(h3)')].map(a => ({
    href: a.getAttribute('href'),
    title: (a.querySelector('h3')||{}).innerText || '',
    cite: ((a.closest('div[data-rpos]')||a.parentElement||{}).querySelector
      ? (a.closest('div[data-rpos]')||a.parentElement).querySelector('cite') : null)?.innerText || ''
  }));
})()`;

for (let p = 0; p < MAX_PAGES; p++) {
  const start = p * 10;
  if (seenPage.has(start)) continue;
  const url = `https://www.google.com/search?q=${encodeURIComponent(`"${ROLE}" ${CLAUSE}`)}&num=20&tbs=qdr:m&start=${start}`;
  const page = await openPage(client, url);
  let rows, blocked = false;
  try {
    const status = await page.evaluate(extractorFor('google'));
    blocked = !status || status.status === 'blocked' || status.status === 'consent';
    rows = blocked ? [] : await page.evaluate(grab);
  } finally { await page.close(); }
  if (blocked) { state.pages.push({ start, blocked: true }); console.error(`BLOCKED at start=${start}`); break; }
  state.pages.push({ start, hits: rows.length, rows });
  writeFileSync(OUT, JSON.stringify(state, null, 2));
  console.error(`  page ${p + 1}: ${rows.length} results`);
  if (rows.length === 0) break;
  const prev = state.pages[state.pages.length - 2];
  if (rows.length < 3 && (prev?.hits ?? 99) < 3) break;
  await sleep(45000 + Math.random() * 25000);
}

// Resolve each distinct href once. These are redirects, not searches, so they
// are paced far more lightly than the SERP queries above.
const all = state.pages.flatMap((p) => p.rows ?? []);
const done = new Map(state.resolved.map((r) => [r.href, r]));
const todo = [...new Map(all.map((r) => [r.href, r])).values()].filter((r) => !done.has(r.href));
console.error(`\nresolving ${todo.length} redirects...`);
for (const [n, r] of todo.entries()) {
  try {
    const tab = await openPage(client, 'https://www.google.com' + r.href, 2200);
    const final = await tab.currentUrl();
    await tab.close();
    state.resolved.push({ href: r.href, title: r.title, cite: r.cite, url: final });
  } catch (e) {
    state.resolved.push({ href: r.href, title: r.title, cite: r.cite, url: null, error: String(e.message).slice(0, 60) });
  }
  if (n % 10 === 0) { writeFileSync(OUT, JSON.stringify(state, null, 2)); console.error(`  ${n + 1}/${todo.length}`); }
  await sleep(1200 + Math.random() * 800);
}
client.close();
writeFileSync(OUT, JSON.stringify(state, null, 2));
const ok = state.resolved.filter((r) => r.url).length;
console.error(`\nGOOGLE "${ROLE}" on ${PLATFORM}: ${state.resolved.length} results, ${ok} resolved to a real URL.`);
