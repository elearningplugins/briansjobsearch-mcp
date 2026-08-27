/**
 * Scores the head-to-head, and is deliberately harsher than the run was.
 *
 * A host-level match says Google returned *something* on the employer's ATS —
 * not that it returned *this posting*. Since Google stopped publishing result
 * URLs, the cite gives host plus a leading path, so the strongest honest test
 * is whether the board token appears in the matched path. Both numbers are
 * reported: the loose one, and the one that survives the doubt.
 */
import { readFileSync } from 'node:fs';
const { results } = JSON.parse(readFileSync('headtohead-results.json', 'utf8'));

const tokenOf = (u) => { try { return new URL(u).pathname.split('/').filter(Boolean)[0] || ''; } catch { return ''; } };
const strict = (r) => r.ats_hit && r.matched_url &&
  tokenOf(r.matched_url).toLowerCase() === tokenOf(r.apply_url).toLowerCase();

const wilson = (k, n) => { if (!n) return [0, 0];
  const p = k / n, z = 1.96, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const m = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - m), Math.min(1, c + m)]; };
const pct = (x) => (x * 100).toFixed(0) + '%';

const rows = [];
for (const g of ['fresh', 'control']) {
  const r = results.filter((x) => x.group === g && x.status === 'ok');
  const ats = r.filter((x) => x.ats_hit).length;
  const str = r.filter(strict).length;
  const none = r.filter((x) => !x.any_hit).length;
  const copies = r.filter((x) => x.any_hit && !x.ats_hit).length;
  const [lo, hi] = wilson(str, r.length);
  rows.push({ group: g, n: r.length, ats, strict: str, copies, none,
    strict_ci: `${pct(str / r.length)} (${pct(lo)}–${pct(hi)})` });
}
console.log('\nHead-to-head — can Google produce the posting the MCP found?\n');
console.log('  group     n   board+token   board host   copies only   nothing');
for (const r of rows) console.log(`  ${r.group.padEnd(8)} ${String(r.n).padStart(2)}   ${String(r.strict).padStart(11)}   ${String(r.ats).padStart(10)}   ${String(r.copies).padStart(11)}   ${String(r.none).padStart(7)}`);
console.log('\n  strict rate (board + matching token):');
for (const r of rows) console.log(`    ${r.group.padEnd(8)} ${r.strict_ci}`);

const aggs = {};
for (const r of results) for (const h of r.hosts ?? []) aggs[h] = (aggs[h] ?? 0) + 1;
console.log('\n  hosts Google returned most often:');
for (const [h, n] of Object.entries(aggs).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`    ${String(n).padStart(3)}  ${h}`);
console.log('');
