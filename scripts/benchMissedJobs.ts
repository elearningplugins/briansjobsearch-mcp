#!/usr/bin/env node
/**
 * The two jobs of #5, and whether this tool can still find them.
 *
 * #7 benchmarked forty-eight sequences against the code as it was and found
 * that only one blind path reached both — and only with a company name and a
 * prototype Zoho parser. This is the standing version of that question, small
 * enough to run before a release:
 *
 *   npm run bench:missed
 *
 * Every route here is blind: no company names, no job titles handed to a search
 * engine, and nothing that depends on a search engine at all. A route that
 * needs to be told the answer is not a route.
 */
import { catalogBoards, lookupByName } from "../src/core/catalog.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { scanSite } from "../src/core/siteScan.js";

/** The postings #5 missed. Matched loosely, so a retitled role still counts. */
const TARGETS = {
  "second nature": (job: { company: string; title: string; apply_url: string }) =>
    /second-nature|second nature/i.test(`${job.company} ${job.apply_url}`) && /quality|qa/i.test(job.title),
  embrace: (job: { company: string; title: string; apply_url: string }) =>
    /embracesoftwareinc|720166000044120234/i.test(job.apply_url) && /qa|quality/i.test(job.title),
};

const ROLES = [
  "QA Engineer",
  "Quality Assurance Engineer",
  "Software Engineer in Test",
  "Test Engineer",
  "SDET",
  "QA Automation Engineer",
  "Quality Engineer",
];
/** Wide, because these postings are from August 2026 and the point is the route. */
const WINDOW_HOURS = 24 * 365;

interface Result {
  route: string;
  ms: number;
  found: string[];
  detail: string;
}

const results: Result[] = [];

async function route(
  name: string,
  run: () => Promise<{ jobs: Array<{ company: string; title: string; apply_url: string }>; detail: string }>,
) {
  const started = Date.now();
  try {
    const { jobs, detail } = await run();
    const found = Object.entries(TARGETS)
      .filter(([, matches]) => jobs.some((job) => matches(job)))
      .map(([target]) => target);
    results.push({ route: name, ms: Date.now() - started, found, detail });
  } catch (error) {
    results.push({ route: name, ms: Date.now() - started, found: [], detail: `failed: ${String(error)}` });
  }
}

// 1. The catalog alone: the slice, paged, with nothing else known.
await route("catalog slice, ashby x US x software, paged to the target", async () => {
  const filter = { sources: ["ashby"], country: "united states", industry: "computer software" };
  const jobs = [];
  for (let offset = 0; offset < 650; offset += 50) {
    const page = catalogBoards({ ...filter, offset });
    if (!page.boards.length) break;
    const result = await expandBoards({
      boards: page.boards,
      roles: ROLES,
      freshness_hours: WINDOW_HOURS,
      defer_salary: true,
      limit: 200,
      max_age_ms: 30 * 60_000,
    });
    jobs.push(...result.jobs);
    if (jobs.some((job) => TARGETS["second nature"](job))) break;
  }
  return { jobs, detail: `${jobs.length} jobs` };
});

// 2. Zoho, which had no expand path at all when #7 was written.
await route("catalog slice, zoho x US x software", async () => {
  const page = catalogBoards({ sources: ["zoho"], country: "united states", industry: "computer software" });
  const result = await expandBoards({
    boards: page.boards,
    roles: ROLES,
    freshness_hours: WINDOW_HOURS,
    defer_salary: true,
    limit: 200,
    max_age_ms: 30 * 60_000,
  });
  return { jobs: result.jobs, detail: `${page.boards.length} boards` };
});

// 3. The catalog as a directory: name to board, no probing.
await route("catalog lookup by name, then expand", async () => {
  const boards = [...lookupByName("Second Nature"), ...lookupByName("Embrace Software Inc.")].map(
    ({ source, token }) => ({ source, token }),
  );
  const result = await expandBoards({
    boards,
    roles: ROLES,
    freshness_hours: WINDOW_HOURS,
    defer_salary: true,
    max_age_ms: 30 * 60_000,
  });
  return { jobs: result.jobs, detail: `${boards.length} boards` };
});

// 4. The cross-company indexes, which need no board token at all.
await route("vendor_search (smartrecruiters + workable)", async () => {
  const result = await vendorSearch({ roles: ROLES, freshness_hours: WINDOW_HOURS, limit: 200, widen_roles: false });
  return { jobs: result.jobs, detail: `${result.meta.queries} queries` };
});

// 5. A company domain, which is what a person usually has.
await route("scan_site on the employer domains", async () => {
  const scans = await Promise.all(["secondnature.com", "embracesoftware.com"].map((site) => scanSite(site)));
  const boards = scans.flatMap((scan) => scan.boards);
  if (!boards.length) return { jobs: [], detail: "no board named on either site" };
  const result = await expandBoards({ boards, roles: ROLES, freshness_hours: WINDOW_HOURS, defer_salary: true });
  return { jobs: result.jobs, detail: `${boards.length} boards from ${scans.length} sites` };
});

const width = Math.max(...results.map((r) => r.route.length));
console.log(`\n${"route".padEnd(width)}  ${"time".padStart(7)}  found`);
for (const result of results) {
  console.log(
    `${result.route.padEnd(width)}  ${`${(result.ms / 1000).toFixed(1)}s`.padStart(7)}  ` +
      `${result.found.length ? result.found.join(" + ") : "—"}   (${result.detail})`,
  );
}

const both = results.filter((r) => r.found.length === 2);
const either = new Set(results.flatMap((r) => r.found));
console.log(`\n${both.length} route(s) found both; ${either.size} of 2 target(s) reachable in total.`);
if (either.size < 2) {
  console.log("A target no route reaches is the finding — say which, and do not report the run as a success.");
  process.exitCode = 1;
}
