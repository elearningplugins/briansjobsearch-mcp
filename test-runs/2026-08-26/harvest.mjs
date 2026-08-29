import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { expandBoards } = require('../../dist/src/core/expandBoards.js');
const { readLearned, learnedContribution } = require('../../dist/src/core/learnedBoards.js');
const { shippedCatalog } = require('../../dist/src/core/catalog.js');

const role = process.argv[2];              // e.g. swe
const urlFile = process.argv[3];
const roles = JSON.parse(process.argv[4]);
const urls = readFileSync(urlFile, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);

const CHUNK = Number(process.env.CHUNK || 25);
const jobs = [], boards = [], warnings = [];
for (let i = 0; i < urls.length; i += CHUNK) {
  const slice = urls.slice(i, i + CHUNK);
  try {
    const r = await expandBoards({ urls: slice, roles, freshness_hours: 744, limit: 200, include_salary: true });
    jobs.push(...(r.jobs || []));
    boards.push(...((r.meta && r.meta.boards) || []));
    warnings.push(...(r.warnings || []));
    console.error(`chunk ${i / CHUNK + 1}: ${(r.jobs || []).length} jobs, ${(r.meta?.boards || []).length} boards, seen ${r.meta?.postings_seen}`);
  } catch (e) {
    console.error(`chunk ${i / CHUNK + 1} FAILED: ${e.message}`);
    warnings.push(`chunk ${i / CHUNK + 1} failed: ${e.message}`);
  }
}
const seen = new Set(), uniq = [];
for (const j of jobs) { const k = j.apply_url; if (!seen.has(k)) { seen.add(k); uniq.push(j); } }
const dir = `test-runs/2026-08-26/mcp`;
writeFileSync(`${dir}/${role}.json`, JSON.stringify({ role, roles, freshness_hours: 744, generated_at: new Date().toISOString(), jobs: uniq, boards, warnings }, null, 2));
const esc = v => v == null ? '' : `"${String(v).replace(/"/g, '""')}"`;
writeFileSync(`${dir}/${role}.csv`, ['employer,title,url,platform,posted_at,freshness_confidence,location,salary',
  ...uniq.map(j => [j.company, j.title, j.apply_url, j.source, j.posted_at, j.freshness_confidence, j.location, j.salary].map(esc).join(','))].join('\n'));

// incremental contribution harvest (LRU eviction is not recoverable)
const learned = readLearned();
const contrib = learnedContribution(learned, shippedCatalog());
const cf = `test-runs/2026-08-26/catalog/contribution-running.json`;
const prev = existsSync(cf) ? JSON.parse(readFileSync(cf, 'utf8')) : [];
const key = r => `${r.source}:${r.token}`;
const map = new Map(prev.map(r => [key(r), r]));
for (const r of contrib) map.set(key(r), r);
writeFileSync(cf, JSON.stringify([...map.values()], null, 2));
console.error(`TOTAL ${uniq.length} unique jobs | boards touched ${boards.length} | learned ${learned.length} | contribution ${map.size}`);
