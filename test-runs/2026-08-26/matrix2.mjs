/**
 * The 12 x 4 matrix, done the way the single-cell comparison established.
 *
 * Per platform: one Google leg per role (BJS's own siteClause, tbs=qdr:m, paged
 * to exhaustion), then a single MCP pass over the whole platform filtered
 * locally for all four roles, then a comparison per cell.
 *
 * Checkpointed per leg. Google is the slow half by design — one query a minute
 * in the operator's own browser — so an interruption should never cost more
 * than the cell in flight.
 */
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const ROLES = [
  { name: 'QA Engineer', slug: 'qa' },
  { name: 'Software Engineer', slug: 'swe' },
  { name: 'Marketing Manager', slug: 'mktg' },
  { name: 'Data Analyst', slug: 'data' },
];
const PLATFORMS = (process.argv[2] || 'greenhouse,lever,ashby,workday,smartrecruiters,workable,recruitee,breezy,jobvite,paylocity,pinpoint,teamtailor').split(',');

const LOG = 'matrix2-progress.json';
const progress = existsSync(LOG) ? JSON.parse(readFileSync(LOG, 'utf8')) : {};
const save = () => writeFileSync(LOG, JSON.stringify(progress, null, 2));

for (const platform of PLATFORMS) {
  console.error(`\n########## ${platform} ##########`);

  for (const role of ROLES) {
    const slug = `${role.slug}-${platform}`;
    if (progress[slug]?.google) { console.error(`skip google ${slug}`); continue; }
    console.error(`\n--- google: ${role.name} x ${platform}`);
    const g = spawnSync('node', ['cell-google.mjs', role.name, platform, slug, '8'], { stdio: 'inherit' });
    if (g.status !== 0) { console.error(`google leg failed for ${slug}`); continue; }
    progress[slug] = { ...(progress[slug] ?? {}), google: true };
    save();
  }

  if (!progress[`_sweep_${platform}`]) {
    console.error(`\n--- mcp sweep: ${platform} (all roles, one pass)`);
    const spec = ROLES.map((r) => `${r.name}:${r.slug}`).join(';');
    const m = spawnSync('node', ['platform-sweep-multi.mjs', platform, spec], { stdio: 'inherit' });
    if (m.status !== 0) { console.error(`mcp sweep failed for ${platform}`); continue; }
    progress[`_sweep_${platform}`] = true;
    save();
  }

  for (const role of ROLES) {
    const slug = `${role.slug}-${platform}`;
    if (existsSync(`sweep-${slug}.json`) && existsSync(`cell-${slug}-google.json`)) {
      spawnSync('node', ['cell-compare.mjs', slug], { stdio: 'inherit' });
      progress[slug] = { ...(progress[slug] ?? {}), done: true };
      save();
    }
  }
}
console.error('\nmatrix2 complete');
