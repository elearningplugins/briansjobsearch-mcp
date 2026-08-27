/**
 * Draws the head-to-head sample: postings the MCP found, split by age.
 *
 * The fresh group is the claim under test. The control group — postings old
 * enough that Google has had weeks to index them — is what makes the result
 * mean anything: if Google finds the old ones and misses the fresh ones, the
 * gap is real. If it misses both, the method is broken and says so.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { catalogBoards } = require('../../dist/src/core/catalog.js');

const PER_GROUP = Number(process.argv[2] || 20);
const SEED = 20260827;
let s = SEED + 7;
const rand = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

const all = catalogBoards({ include_unclassified: true, limit: 0 });
const rows = all.boards || all.rows || [];
const idx = new Set();
while (idx.size < 900) idx.add(Math.floor(rand() * all.total));
const sample = [...idx].map((i) => rows[i]).filter(Boolean).map(({ source, token }) => ({ source, token }));

const now = Date.now();
const fresh = [], control = [];
const CHUNK = 200;
for (let i = 0; i < sample.length && (fresh.length < PER_GROUP * 3 || control.length < PER_GROUP * 3); i += CHUNK) {
  const r = await expandBoards({ boards: sample.slice(i, i + CHUNK), freshness_hours: 720, limit: 0, include_salary: false });
  for (const j of r.jobs ?? []) {
    // Only postings whose age the ATS itself vouches for. A control group
    // built on a guessed date would prove nothing.
    if (j.freshness_confidence !== 'high' || !j.posted_at || !j.title || !j.company) continue;
    const ageH = (now - Date.parse(j.posted_at)) / 3600000;
    const rec = { title: j.title, company: j.company, apply_url: j.apply_url, source: j.source,
      posted_at: j.posted_at, age_hours: +ageH.toFixed(1) };
    // A company name that is really an ATS tenant UUID cannot be queried, and
    // scoring it as a miss would blame Google for our own bad label.
    if (!/[a-z]/i.test(rec.company) || /^[0-9a-f]{6,}\b/i.test(rec.company.replace(/\s+/g, ''))) continue;
    if (ageH <= 24) fresh.push(rec);
    else if (ageH >= 24 * 14) control.push(rec);
  }
  console.error(`  ${i / CHUNK + 1}: fresh ${fresh.length}, control ${control.length}`);
}

// At most two per employer. One hospital posting 40 roles a day would
// otherwise decide the result by itself, and the question is about postings in
// general, not about how well Google indexes one careers site.
const pick = (arr) => { const out = [], seen = new Map(), pool = [...arr];
  while (out.length < Math.min(PER_GROUP, arr.length) && pool.length) {
    const c = pool.splice(Math.floor(rand() * pool.length), 1)[0];
    const n = (seen.get(c.company) ?? 0);
    if (n >= 2) continue;
    seen.set(c.company, n + 1); out.push(c);
  }
  return out; };
const set = { seed: SEED, drawn_at: new Date().toISOString(),
  fresh: pick(fresh), control: pick(control) };
writeFileSync('headtohead-postings.json', JSON.stringify(set, null, 2));
console.error(`\ndrawn: ${set.fresh.length} fresh (<24h), ${set.control.length} control (>=14d)`);
