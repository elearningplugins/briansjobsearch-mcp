#!/usr/bin/env node
/**
 * Is the MCP as good as, or better than, the site?
 *
 * The site's answer to a search is the set of postings behind the links it
 * generates. This takes that set as ground truth, expands the same employers
 * through their board APIs, and reports what each finds that the other does not
 * — plus how much of each set is actually live and actually fresh, which is
 * where the two approaches differ most.
 *
 *   node dist/scripts/compare.js <oracle.json> [freshness_hours]
 *
 * The oracle file is whatever the site's own searches returned: a JSON array of
 * URLs, or {jobs:[{apply_url}]}.
 */
import { readFileSync } from "node:fs";
import { expandBoards, boardFromUrl } from "../src/core/expandBoards.js";
import { checkLiveness } from "../src/core/liveness.js";
import { mapLimit } from "../src/core/http.js";
import { normalizeUrl } from "../src/core/normalize.js";
import { verifyJobs } from "../src/core/verifyJobs.js";

function loadUrls(path: string): string[] {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const entries = Array.isArray(parsed) ? parsed : ((parsed as { jobs?: unknown[] }).jobs ?? []);
  return entries
    .map((e) =>
      typeof e === "string"
        ? e
        : ((e as { apply_url?: string; url?: string }).apply_url ?? (e as { url?: string }).url),
    )
    .filter((u): u is string => Boolean(u));
}

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : "—");

async function main() {
  const path = process.argv[2];
  const hours = Number(process.argv[3] ?? 168);
  if (!path) {
    process.stderr.write("usage: compare <oracle.json> [freshness_hours]\n");
    process.exit(2);
  }

  const siteUrls = [...new Set(loadUrls(path))];
  const boards = [
    ...new Set(
      siteUrls
        .map(boardFromUrl)
        .filter(Boolean)
        .map((b) => `${b!.source}:${b!.token}`),
    ),
  ];

  // --- what the site found -------------------------------------------------
  const siteVerified = await verifyJobs({ urls: siteUrls, freshness_hours: 0, limit: 500 });
  const siteLive = siteVerified.jobs;
  const siteFresh = siteLive.filter((j) => j.posted_at && Date.now() - Date.parse(j.posted_at) <= hours * 3_600_000);

  // --- what expanding the same employers finds ------------------------------
  const expanded = await expandBoards({
    urls: siteUrls,
    freshness_hours: hours,
    limit: 500,
    defer_salary: true,
  });

  const siteKeys = new Set(siteLive.map((j) => normalizeUrl(j.apply_url)));
  const mcpKeys = new Set(expanded.jobs.map((j) => normalizeUrl(j.apply_url)));
  const onlyMcp = expanded.jobs.filter((j) => !siteKeys.has(normalizeUrl(j.apply_url)));
  const onlySite = siteFresh.filter((j) => !mcpKeys.has(normalizeUrl(j.apply_url)));

  // Dead-link rate is the clearest quality difference, so measure both sides.
  const siteVerdicts = await mapLimit(siteUrls.slice(0, 60), 5, (u) => checkLiveness(u));
  const siteDead = siteVerdicts.filter((v) => !v.live).length;
  const mcpVerdicts = await mapLimit(expanded.jobs.slice(0, 60), 5, (j) => checkLiveness(j.apply_url));
  const mcpDead = mcpVerdicts.filter((v) => !v.live).length;

  process.stdout.write(`
Comparison over ${boards.length} employer board(s), ${hours}h window

                                    site        mcp
  postings surfaced             ${String(siteUrls.length).padStart(8)}   ${String(expanded.meta.postings_seen).padStart(8)}  (mcp reads whole boards)
  still live                    ${String(siteLive.length).padStart(8)}   ${String(expanded.jobs.length).padStart(8)}
  inside the window             ${String(siteFresh.length).padStart(8)}   ${String(expanded.jobs.length).padStart(8)}
  dead links returned           ${String(siteDead).padStart(8)}   ${String(mcpDead).padStart(8)}
  dead-link rate                ${pct(siteDead, Math.min(siteUrls.length, 60)).padStart(8)}   ${pct(mcpDead, Math.min(expanded.jobs.length, 60)).padStart(8)}

  found only by the mcp         ${String(onlyMcp.length).padStart(8)}
  found only by the site        ${String(onlySite.length).padStart(8)}
`);

  if (onlyMcp.length) {
    process.stdout.write("\n  Fresh jobs at these employers that the site's search did not surface:\n");
    for (const job of onlyMcp.slice(0, 10)) {
      const age = job.posted_at ? `${((Date.now() - Date.parse(job.posted_at)) / 3_600_000).toFixed(0)}h` : "undated";
      process.stdout.write(
        `    ${age.padStart(7)}  ${job.company.slice(0, 18).padEnd(18)} ${job.title.slice(0, 44)}\n`,
      );
    }
  }
  if (onlySite.length) {
    process.stdout.write("\n  In the site's results but missed by board expansion (investigate):\n");
    for (const job of onlySite.slice(0, 10)) {
      process.stdout.write(`    ${job.company.slice(0, 18).padEnd(18)} ${job.title.slice(0, 44)}\n`);
    }
  }
}

main().catch((error) => {
  process.stderr.write(`compare failed: ${String(error)}\n`);
  process.exit(1);
});
