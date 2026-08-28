/**
 * The role x platform matrix, run one cell at a time and checkpointed.
 *
 * A cell is the apples-to-apples comparison: one role, one platform, 30 days,
 * BJS's own site clause on Google's side paged to exhaustion, and every board
 * of that platform the catalog holds on the MCP's. Both halves are asked the
 * same question and both are allowed to finish.
 *
 * Sequential on purpose. Google is paced at roughly a query a minute because
 * the browser is the operator's own, and two cells at once would double the
 * rate against one session.
 *
 *   node matrix.mjs "QA Engineer:qa" greenhouse,lever,ashby
 */
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const roles = (process.argv[2] || 'QA Engineer:qa').split(';').map((r) => {
  const [name, slug] = r.split(':'); return { name, slug };
});
const platforms = (process.argv[3] || 'greenhouse').split(',');
const LOG = 'matrix-progress.json';
const progress = existsSync(LOG) ? JSON.parse(readFileSync(LOG, 'utf8')) : {};

for (const role of roles) {
  for (const platform of platforms) {
    const slug = `${role.slug}-${platform}`;
    if (progress[slug]?.done) { console.error(`skip ${slug} (done)`); continue; }
    console.error(`\n=== ${role.name} x ${platform} ===`);

    if (!existsSync(`cell-${slug}-google.json`) || !progress[slug]?.google) {
      const g = spawnSync('node', ['cell-google.mjs', role.name, platform, slug, '8'], { stdio: 'inherit' });
      if (g.status !== 0) { console.error(`google leg failed for ${slug}`); continue; }
      progress[slug] = { ...(progress[slug] ?? {}), google: true };
      writeFileSync(LOG, JSON.stringify(progress, null, 2));
    }
    if (!existsSync(`sweep-${slug}.json`)) {
      const m = spawnSync('node', ['platform-sweep.mjs', platform, role.name, slug], { stdio: 'inherit' });
      if (m.status !== 0) { console.error(`mcp leg failed for ${slug}`); continue; }
    }
    spawnSync('node', ['cell-compare.mjs', slug], { stdio: 'inherit' });
    progress[slug] = { google: true, mcp: true, done: true };
    writeFileSync(LOG, JSON.stringify(progress, null, 2));
  }
}
console.error('\nmatrix complete');
