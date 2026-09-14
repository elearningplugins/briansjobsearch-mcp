#!/usr/bin/env node
/**
 * Grades the pipeline against briansjobsearch.com's own methodology.
 *
 * BJS does not host a job database — it generates one targeted search per ATS.
 * So the ground truth for a query is the union of results behind every link BJS
 * would render for it. `fetchOracleSet` rebuilds those queries verbatim; this
 * script runs the MCP pipeline over the same query and reports what we missed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { findJobs } from "../src/core/findJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { mapLimit } from "../src/core/http.js";
import { createProviderAsync, type SearchProvider } from "../src/providers/index.js";
import { enrich, companyFromHost } from "../src/enrich/index.js";
import { sourceForUrl } from "../src/core/sources.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { buildSearchPlan } from "../src/core/searchPlan.js";
import { fetchOracleSet, bjsQueries, matchKeys, type OracleJob } from "../src/validate/bjsOracle.js";
import type { FindJobsInput, Job } from "../src/core/types.js";
import { log } from "../src/log.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

interface TestQuery {
  label: string;
  shape: string;
  roles: string[];
  location?: string;
  excludeRemote?: boolean;
  freshness_hours?: number;
  limit?: number;
  /** Restrict both the oracle and the pipeline to these sources. */
  sources?: string[];
}

interface Suite {
  acceptance: {
    recall_common_roles: number;
    dead_link_rate: number;
    freshness_accuracy_high_confidence: number;
  };
  queries: TestQuery[];
}

/**
 * The plan_search + verify_jobs path, measured on the oracle set itself.
 *
 * That path has the host AI run the very queries BJS generates, so its
 * discovery recall is BJS's by construction — there is nothing to measure
 * there. What is worth measuring is the half this server actually performs:
 * how much of what BJS surfaces is already dead or stale, and how much of it
 * we can establish a trustworthy posted date for.
 */
interface PlanPathReport {
  planQueries: number;
  planMatchesOracle: boolean;
  submitted: number;
  verified: number;
  /** BJS results that were already dead when checked. */
  deadInOracle: number;
  staleInOracle: number;
  undated: number;
  highConfidence: number;
  rejectionReasons: Record<string, number>;
}

interface QueryReport {
  label: string;
  shape: string;
  oracleCount: number;
  oracleBlocked: number;
  oracleTotalQueries: number;
  mcpCount: number;
  /** The cap the pipeline was run with, so a limit-bound recall can be spotted. */
  mcpLimit: number;
  recall: number | null;
  matched: number;
  missed: OracleJob[];
  extras: Job[];
  deadLinkRate: number | null;
  deadExamples: Array<{ url: string; reason: string }>;
  freshnessAccuracy: number | null;
  highConfidenceCount: number;
  warnings: string[];
  plan: PlanPathReport;
}

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);

/**
 * Loads an oracle set from disk instead of searching for it.
 *
 * The plan_search path has a host AI do the searching, so grading it honestly
 * means grading the URLs a host AI actually returned. Point --oracle at a JSON
 * file of `{apply_url, title}` (or bare URL strings) and the harness measures
 * that set rather than scraping one for itself.
 */
function loadOracleFile(path: string): { jobs: OracleJob[]; blockedQueries: number; totalQueries: number } {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const entries = Array.isArray(parsed) ? parsed : ((parsed as { jobs?: unknown[] }).jobs ?? []);

  const jobs: OracleJob[] = [];
  for (const entry of entries) {
    const record = typeof entry === "string" ? { apply_url: entry } : (entry as Record<string, string>);
    const url = record.apply_url ?? record.url;
    if (!url) continue;
    jobs.push({
      apply_url: url,
      company: record.company ?? companyFromHost(url),
      title: record.title ?? "",
      source: sourceForUrl(url),
    });
  }
  log.info("oracle loaded from file", { path, jobs: jobs.length });
  return { jobs, blockedQueries: 0, totalQueries: 0 };
}

async function gradeQuery(
  query: TestQuery,
  suite: Suite,
  provider: SearchProvider,
  oracleFile?: string,
  planOnlyMode = false,
): Promise<QueryReport> {
  log.info("validating", query.label);

  const oracle = oracleFile
    ? loadOracleFile(oracleFile)
    : await fetchOracleSet(
        {
          label: query.label,
          roles: query.roles,
          location: query.location,
          excludeRemote: query.excludeRemote,
          freshness_hours: query.freshness_hours,
          sources: query.sources,
        },
        provider,
      );

  const input: FindJobsInput = {
    roles: query.roles,
    location: query.location,
    remote: query.excludeRemote ? false : undefined,
    freshness_hours: query.freshness_hours ?? 24,
    limit: query.limit ?? 25,
    sources: query.sources,
  };
  const result = planOnlyMode
    ? {
        jobs: [],
        warnings: ["find_jobs was skipped (--plan-only)."],
        meta: {
          queried_sources: [],
          provider: "skipped",
          counts: { raw_hits: 0, after_dedupe: 0, after_freshness: 0, after_liveness: 0, returned: 0 },
          elapsed_ms: 0,
        },
      }
    : await findJobs(input, { provider });

  // --- recall / extras ----------------------------------------------------
  const mcpKeys = new Set(result.jobs.flatMap((job) => matchKeys(job)));
  const missed = oracle.jobs.filter((job) => !matchKeys(job).some((key) => mcpKeys.has(key)));
  const matched = oracle.jobs.length - missed.length;

  const oracleKeys = new Set(oracle.jobs.flatMap((job) => matchKeys(job)));
  const extras = result.jobs.filter((job) => !matchKeys(job).some((key) => oracleKeys.has(key)));

  // --- dead links ---------------------------------------------------------
  // findJobs already drops what it cannot verify; re-checking here proves it.
  const verdicts = await mapLimit(result.jobs, 5, (job) => checkLiveness(job.apply_url));
  const dead = result.jobs
    .map((job, index) => ({ job, verdict: verdicts[index] }))
    .filter((entry) => !entry.verdict.live);

  // --- freshness accuracy -------------------------------------------------
  // Re-derive the timestamp from the ATS, independently of what the run cached.
  const highConfidence = result.jobs.filter((job) => job.freshness_confidence === "high");
  const windowMs = (query.freshness_hours ?? 24) * 3600_000;
  const now = Date.now();

  const rechecked = await mapLimit(highConfidence, 5, async (job) => {
    const fields = await enrich({
      url: job.apply_url,
      title: job.title,
      snippet: job.snippet,
      source: job.source,
    });
    if (!fields.posted_at) return false;
    const stamp = Date.parse(fields.posted_at);
    // Allow an hour of slack for clock and timezone drift between systems.
    return !Number.isNaN(stamp) && now - stamp <= windowMs + 3600_000;
  });
  const accurate = rechecked.filter(Boolean).length;

  // --- the plan_search + verify_jobs path ---------------------------------
  const plan = buildSearchPlan({
    roles: query.roles,
    location: query.location,
    remote: query.excludeRemote ? false : undefined,
    freshness_hours: query.freshness_hours ?? 24,
    sources: query.sources,
  });
  // The plan a host AI would run must be the same search the oracle ran.
  const planQuerySet = new Set(plan.searches.map((s) => s.query));
  const oracleQuerySet = new Set(
    bjsQueries({
      label: query.label,
      roles: query.roles,
      location: query.location,
      excludeRemote: query.excludeRemote,
      freshness_hours: query.freshness_hours,
      sources: query.sources,
    }).map((q: { query: string }) => q.query),
  );
  const planMatchesOracle =
    planQuerySet.size === oracleQuerySet.size && [...planQuerySet].every((q) => oracleQuerySet.has(q));

  const verified = await verifyJobs({
    urls: oracle.jobs.map((job) => ({ url: job.apply_url, title: job.title })),
    freshness_hours: query.freshness_hours ?? 24,
    limit: 100,
  });

  const reasons: Record<string, number> = {};
  for (const item of verified.rejected) {
    const key = item.reason.startsWith("not live") ? "not live" : item.reason.split(":")[0];
    reasons[key] = (reasons[key] ?? 0) + 1;
  }

  const planReport: PlanPathReport = {
    planQueries: plan.searches.length,
    planMatchesOracle,
    submitted: verified.meta.submitted,
    verified: verified.jobs.length,
    deadInOracle: verified.rejected.filter((r) => r.reason.startsWith("not live")).length,
    staleInOracle: verified.rejected.filter((r) => r.reason.includes("window")).length,
    undated: verified.jobs.filter((j) => j.posted_at === null).length,
    highConfidence: verified.jobs.filter((j) => j.freshness_confidence === "high").length,
    rejectionReasons: reasons,
  };

  return {
    label: query.label,
    shape: query.shape,
    plan: planReport,
    oracleCount: oracle.jobs.length,
    oracleBlocked: oracle.blockedQueries,
    oracleTotalQueries: oracle.totalQueries,
    mcpCount: result.jobs.length,
    mcpLimit: input.limit ?? 25,
    recall: oracle.jobs.length ? matched / oracle.jobs.length : null,
    matched,
    missed: missed.slice(0, 10),
    extras: extras.slice(0, 10),
    deadLinkRate: result.jobs.length ? dead.length / result.jobs.length : null,
    deadExamples: dead.slice(0, 10).map((entry) => ({
      url: entry.job.apply_url,
      reason: entry.verdict.reason ?? "unknown",
    })),
    freshnessAccuracy: highConfidence.length ? accurate / highConfidence.length : null,
    highConfidenceCount: highConfidence.length,
    warnings: result.warnings,
  };
}

function renderReport(reports: QueryReport[], suite: Suite, providerName: string): string {
  const lines: string[] = [
    "# Validation report",
    "",
    `Generated ${new Date().toISOString()} · provider \`${providerName}\``,
    "",
    "Ground truth is the union of results behind every per-ATS search link",
    "briansjobsearch.com generates for the same query. See METHODOLOGY.md.",
    "",
    "## Summary",
    "",
    "| Query | Shape | BJS jobs | MCP jobs | Recall | Dead links | Freshness (high conf.) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const report of reports) {
    lines.push(
      `| ${report.label} | ${report.shape} | ${report.oracleCount} | ${report.mcpCount} | ` +
        `${pct(report.recall)} | ${pct(report.deadLinkRate)} | ${pct(report.freshnessAccuracy)} |`,
    );
  }

  const common = reports.filter((r) => r.shape === "common" && r.recall !== null);
  const commonRecall = common.length ? common.reduce((sum, r) => sum + (r.recall ?? 0), 0) / common.length : null;
  const deadRates = reports.filter((r) => r.deadLinkRate !== null);
  const deadRate = deadRates.length
    ? deadRates.reduce((sum, r) => sum + (r.deadLinkRate ?? 0), 0) / deadRates.length
    : null;
  const freshRates = reports.filter((r) => r.freshnessAccuracy !== null);
  const freshRate = freshRates.length
    ? freshRates.reduce((sum, r) => sum + (r.freshnessAccuracy ?? 0), 0) / freshRates.length
    : null;

  const check = (actual: number | null, bar: number, higherIsBetter = true) => {
    if (actual === null) return "no data";
    const passed = higherIsBetter ? actual >= bar : actual <= bar;
    return passed ? "PASS" : "FAIL";
  };

  lines.push(
    "",
    "## Acceptance bar",
    "",
    "| Metric | Bar | Actual | Result |",
    "| --- | --- | --- | --- |",
    `| Recall on common roles | >= ${pct(suite.acceptance.recall_common_roles)} | ${pct(commonRecall)} | ${check(commonRecall, suite.acceptance.recall_common_roles)} |`,
    `| Dead-link rate | <= ${pct(suite.acceptance.dead_link_rate)} | ${pct(deadRate)} | ${check(deadRate, suite.acceptance.dead_link_rate, false)} |`,
    `| Freshness accuracy (high confidence) | >= ${pct(suite.acceptance.freshness_accuracy_high_confidence)} | ${pct(freshRate)} | ${check(freshRate, suite.acceptance.freshness_accuracy_high_confidence)} |`,
    "",
    "## The plan_search + verify_jobs path",
    "",
    "Here the host AI runs the searches, so discovery recall is BJS's own by",
    "construction — the table below confirms the generated plan is query-for-query",
    "identical to the oracle's. What is measured is the half this server performs:",
    "verifying BJS's raw results.",
    "",
    "| Query | Plan == oracle | BJS jobs | Verified | Already dead | Stale | Undated | High conf. |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const report of reports) {
    const p = report.plan;
    lines.push(
      `| ${report.label} | ${p.planMatchesOracle ? "yes" : "**NO**"} | ${p.submitted} | ${p.verified} | ` +
        `${p.deadInOracle} | ${p.staleInOracle} | ${p.undated} | ${p.highConfidence} |`,
    );
  }

  const totalSubmitted = reports.reduce((sum, r) => sum + r.plan.submitted, 0);
  const totalDead = reports.reduce((sum, r) => sum + r.plan.deadInOracle, 0);
  const totalVerified = reports.reduce((sum, r) => sum + r.plan.verified, 0);
  const totalHigh = reports.reduce((sum, r) => sum + r.plan.highConfidence, 0);

  lines.push(
    "",
    `Across every query, **${totalDead} of ${totalSubmitted}** postings that BJS surfaced ` +
      `(${pct(totalSubmitted ? totalDead / totalSubmitted : null)}) were already dead when checked. ` +
      `That is the value this path adds over handing a user raw search results.`,
    "",
    `Of the ${totalVerified} verified postings, ${totalHigh} ` +
      `(${pct(totalVerified ? totalHigh / totalVerified : null)}) carry an authoritative ATS timestamp.`,
    "",
    "**Reading the stale and high-confidence columns together.** A high stale count",
    "next to a low high-confidence count is not a fault in enrichment — it is the",
    "signature of a host search with no recency filter. Postings that carry a real",
    "ATS timestamp get correctly dropped for being outside the window, while undated",
    "ones survive it by policy, so the survivors skew low-confidence. If that pattern",
    "shows up, the search feeding this needs a date filter, or the window needs",
    "widening and the ranking left to the verified dates.",
    "",
    "## Per-query detail",
    "",
  );

  // Recall is only meaningful when the pipeline was allowed to return as much
  // as the oracle holds; flag any query where the cap was the binding limit.
  for (const report of reports) {
    if (report.mcpCount >= report.mcpLimit && report.oracleCount > report.mcpLimit) {
      lines.push(
        `> **${report.label}** returned its maximum of ${report.mcpLimit} against an oracle of ` +
          `${report.oracleCount}, so its recall measures the limit, not coverage. Raise \`limit\`.`,
        "",
      );
    }
  }

  for (const report of reports) {
    lines.push(`### ${report.label}`, "");
    lines.push(
      `- BJS oracle: ${report.oracleCount} jobs from ${report.oracleTotalQueries} searches ` +
        `(${report.oracleBlocked} blocked or empty)`,
      `- MCP returned: ${report.mcpCount}; matched ${report.matched} of the oracle set`,
      `- High-confidence timestamps: ${report.highConfidenceCount}`,
      "",
    );

    if (report.missed.length) {
      lines.push("**Missed by the MCP** (fix the query pattern or source coverage for these):", "");
      for (const job of report.missed) {
        lines.push(`- \`${job.source}\` ${job.title || "(untitled)"} — ${job.apply_url}`);
      }
      lines.push("");
    }
    if (report.deadExamples.length) {
      lines.push("**Dead links returned** (each one is a bug in the liveness check):", "");
      for (const dead of report.deadExamples) lines.push(`- ${dead.url} — ${dead.reason}`);
      lines.push("");
    }
    if (report.extras.length) {
      lines.push("**Found beyond the oracle** (coverage upside, or noise — inspect):", "");
      for (const job of report.extras) {
        lines.push(`- \`${job.source}\` ${job.title} at ${job.company} — ${job.apply_url}`);
      }
      lines.push("");
    }
    if (report.warnings.length) {
      lines.push("**Run warnings:**", "");
      for (const warning of report.warnings) lines.push(`- ${warning}`);
      lines.push("");
    }
  }

  return lines.join("\n");
}

async function main() {
  const suite = JSON.parse(readFileSync(resolve(repoRoot, "test/queries.json"), "utf8")) as Suite;
  const args = process.argv.slice(2);
  const only = args.find((arg) => !arg.startsWith("--"));
  const oracleFile = args.find((a) => a.startsWith("--oracle="))?.split("=")[1];
  // With a supplied oracle there is nothing to search for, so skip find_jobs.
  const planOnly = args.includes("--plan-only") || Boolean(oracleFile);
  const queries = only ? suite.queries.filter((q) => q.label === only) : suite.queries;

  if (!queries.length) {
    process.stderr.write(`no query matched "${only}"\n`);
    process.exit(2);
  }

  // One provider for the whole sweep: a browser connection is worth reusing.
  const provider = await createProviderAsync();
  const reports: QueryReport[] = [];
  try {
    for (const query of queries) {
      reports.push(await gradeQuery(query, suite, provider, oracleFile, planOnly));
    }
  } finally {
    provider.close?.();
  }

  const report = renderReport(reports, suite, provider.name);
  const out = resolve(repoRoot, "validation-report.md");
  writeFileSync(out, `${report}\n`);
  process.stdout.write(`${report}\n\nWrote ${out}\n`);
}

main().catch((error) => {
  process.stderr.write(`validate failed: ${String(error)}\n`);
  process.exit(1);
});
