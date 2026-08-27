/**
 * Asks Google, in the operator's own Chrome, whether it can find each posting
 * the MCP already found — with no time filter at all. Not "does it rank well",
 * but "can it produce this page under any circumstances".
 *
 * Paced like a person: one tab at a time, 45-75s between queries, nothing
 * concurrent. The pacing is the experiment's cost and its safety margin both.
 * A CAPTCHA is handed to the human rather than routed around.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ChromeProvider } = require('../../dist/src/providers/chrome.js');

const set = JSON.parse(readFileSync('headtohead-postings.json', 'utf8'));
const OUT = 'headtohead-results.json';
const done = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { results: [] };
const seen = new Set(done.results.map((r) => r.apply_url));

// Google no longer publishes the destination URL on a result; the extractor
// recovers host and leading path from the <cite>, and the posting id is gone.
// So the question is asked at the host level, which is the honest resolution
// of the evidence: did Google return the employer's own ATS at all?
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

const provider = new ChromeProvider('http://127.0.0.1:9333', 'google', 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queue = [...set.fresh.map((j) => ({ ...j, group: 'fresh' })),
               ...set.control.map((j) => ({ ...j, group: 'control' }))]
  .filter((j) => !seen.has(j.apply_url));
// Interleave, so a block partway through does not take out one whole group and
// leave a comparison between a full arm and an empty one.
queue.sort((a, b) => (a.group === b.group ? 0 : a.group === 'fresh' ? -1 : 1));
const inter = []; const f = queue.filter(q => q.group === 'fresh'), c = queue.filter(q => q.group === 'control');
for (let i = 0; i < Math.max(f.length, c.length); i++) { if (f[i]) inter.push(f[i]); if (c[i]) inter.push(c[i]); }

console.error(`${inter.length} queries to run, ~${Math.round(inter.length * 60 / 60)} min\n`);

for (const [n, job] of inter.entries()) {
  const query = `"${job.title.trim()}" "${job.company.trim()}"`;
  let rec = { ...job, query, status: 'error', ats_hit: false, any_hit: false, matched_url: null, hits: 0, hosts: [] };
  try {
    // freshnessHours 0 = no qdr filter. The question is whether Google has the
    // page at all, not whether it agrees about the date.
    const hits = await provider.search({ query, source: job.source, role: job.title, freshnessHours: 0 });
    rec.hits = hits.length;
    rec.status = 'ok';
    const target = hostOf(job.apply_url);
    rec.hosts = [...new Set(hits.map((h) => hostOf(h.url)).filter(Boolean))];
    rec.any_hit = hits.length > 0;
    const hit = hits.find((h) => hostOf(h.url) === target);
    if (hit) { rec.ats_hit = true; rec.matched_url = hit.url; }
  } catch (e) {
    rec.error = String(e.message || e);
    if (/rate|429|blocked/i.test(rec.error)) {
      console.error(`\nBLOCKED at query ${n + 1}. Stopping — results so far are saved.`);
      done.results.push(rec); writeFileSync(OUT, JSON.stringify(done, null, 2)); break;
    }
  }
  done.results.push(rec);
  writeFileSync(OUT, JSON.stringify(done, null, 2));
  console.error(`${String(n + 1).padStart(2)}/${inter.length} ${rec.group.padEnd(7)} ${rec.ats_hit ? 'ATS    ' : rec.any_hit ? 'copies ' : 'nothing'} ${String(rec.hits).padStart(2)} hits  ${job.company.slice(0, 24)} — ${job.title.slice(0, 34)}`);
  if (n < inter.length - 1) await sleep(45000 + Math.random() * 30000);
}
provider.close();

const tally = (g) => { const r = done.results.filter((x) => x.group === g && x.status === 'ok');
  return { n: r.length, ats: r.filter((x) => x.ats_hit).length, any: r.filter((x) => x.any_hit).length }; };
const fr = tally('fresh'), cr = tally('control');
done.summary = { fresh: fr, control: cr,
  fresh_ats_rate: fr.n ? +(fr.ats / fr.n).toFixed(3) : null,
  control_ats_rate: cr.n ? +(cr.ats / cr.n).toFixed(3) : null };
writeFileSync(OUT, JSON.stringify(done, null, 2));
console.error(`\nFRESH   ATS posting ${fr.ats}/${fr.n} | any result ${fr.any}/${fr.n}`);
console.error(`CONTROL ATS posting ${cr.ats}/${cr.n} | any result ${cr.any}/${cr.n}`);
