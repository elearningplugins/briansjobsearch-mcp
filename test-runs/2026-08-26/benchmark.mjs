/**
 * The claim this MCP makes, measured — and stated with an error bar.
 *
 * A census of the catalog is not the goal and never was. Reading all 126,467
 * boards is ~5.8 hours per role and answers a question about one afternoon.
 * A random sample answers the question about the *population*, cheaply enough
 * to re-run weekly and watch the number move.
 *
 * Three things get measured, because three things are being claimed:
 *
 *   1. FRESHNESS — what share of live postings are younger than a search
 *      engine can rank. Search ranks on accumulated links; a posting hours old
 *      has none. This is the number that justifies the tool existing.
 *   2. AUTHORITY  — what share of postings carry the ATS's own timestamp
 *      (freshness_confidence "high") rather than a crawl date. An aggregator
 *      cannot produce this column at all.
 *   3. YIELD      — postings per board, which sizes a full crawl if this is
 *      ever pointed at a database instead of a chat.
 *
 *   node benchmark.mjs [sampleSize] [seed]
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const N = Number(process.argv[2] || 1500);
const SEED = Number(process.argv[3] || 20260827);

// Deterministic PRNG: the sample must be reproducible, or the number is an
// anecdote. Same seed, same boards, so a later run measures change rather
// than a different draw.
let s = SEED;
const rand = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

// One call, `limit: 0`, then index into the array. Drawing the sample with one
// catalogBoards call *per board* re-filters and re-merges all 126k rows every
// time — 500 draws never finished in ten minutes. Same trap as FINDING 12.
const all = catalogBoards({ include_unclassified: true, limit: 0 });
const rows = all.boards || all.rows || [];
const total = all.total;
const idx = new Set();
while (idx.size < Math.min(N, total)) idx.add(Math.floor(rand() * total));

const sample = [];
for (const i of idx) {
  const row = rows[i];
  if (row) sample.push({ source: row.source, token: row.token });
}
console.error(`sampled ${sample.length} of ${total} boards (seed ${SEED})`);

const now = Date.now();
const H = (h) => h * 3600 * 1000;
const stats = { boards_sampled: sample.length, catalog_total: total, seed: SEED,
  reachable: 0, postings: 0, by_age: { h24: 0, d7: 0, d30: 0 }, high_confidence: 0,
  by_source: {}, sampled_at: new Date().toISOString() };

const CHUNK = 200;
for (let i = 0; i < sample.length; i += CHUNK) {
  const batch = sample.slice(i, i + CHUNK);
  // limit 0 and no roles filter: this measures the board's whole output, not a
  // role's slice. A cap here would measure the cap.
  const r = await expandBoards({ boards: batch, freshness_hours: 720, limit: 0,
    include_salary: false, include_undated: true });
  for (const b of r.meta?.boards ?? []) if (b.reachable) stats.reachable++;
  for (const j of r.jobs ?? []) {
    stats.postings++;
    const src = stats.by_source[j.source] ??= { postings: 0, h24: 0, high: 0 };
    src.postings++;
    if (j.freshness_confidence === 'high') { stats.high_confidence++; src.high++; }
    if (j.posted_at) {
      const age = now - Date.parse(j.posted_at);
      if (age <= H(24)) { stats.by_age.h24++; src.h24++; }
      if (age <= H(24 * 7)) stats.by_age.d7++;
      if (age <= H(24 * 30)) stats.by_age.d30++;
    }
  }
  console.error(`  batch ${i / CHUNK + 1}/${Math.ceil(sample.length / CHUNK)}: ${stats.postings} postings`);
}

// Wilson score interval — correct for proportions near 0, which the 24h share
// is. A normal approximation would hand back a negative lower bound.
const wilson = (k, n) => {
  if (!n) return [0, 0];
  const p = k / n, z = 1.96, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const m = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - m), Math.min(1, c + m)];
};
const pct = (x) => (x * 100).toFixed(1) + '%';
const ci = (k, n) => { const [lo, hi] = wilson(k, n); return `${pct(k / n)} (95% CI ${pct(lo)}–${pct(hi)})`; };

stats.yield_per_reachable_board = +(stats.postings / stats.reachable).toFixed(2);
stats.projected_postings_in_catalog = Math.round(stats.postings / stats.boards_sampled * total);
stats.claims = {
  posted_within_24h: ci(stats.by_age.h24, stats.postings),
  posted_within_7d: ci(stats.by_age.d7, stats.postings),
  authoritative_timestamp: ci(stats.high_confidence, stats.postings),
};
writeFileSync('benchmark.json', JSON.stringify(stats, null, 2));

console.log(`\nBenchmark — ${sample.length} boards sampled at random from ${total.toLocaleString()}\n`);
console.log(`  reachable boards            ${stats.reachable} (${pct(stats.reachable / stats.boards_sampled)})`);
console.log(`  live postings read          ${stats.postings}`);
console.log(`  yield per reachable board   ${stats.yield_per_reachable_board}`);
console.log(`  projected catalog-wide      ~${stats.projected_postings_in_catalog.toLocaleString()} postings\n`);
console.log(`  posted within 24h           ${stats.claims.posted_within_24h}`);
console.log(`  posted within 7 days        ${stats.claims.posted_within_7d}`);
console.log(`  ATS's own timestamp         ${stats.claims.authoritative_timestamp}\n`);
