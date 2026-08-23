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
import { enrich } from "../src/enrich/index.js";
import { fetchOracleSet, matchKeys, type OracleJob } from "../src/validate/bjsOracle.js";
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
}

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);

async function gradeQuery(
  query: TestQuery,
  suite: Suite,
  provider: SearchProvider,
): Promise<QueryReport> {
  log.info("validating", query.label);

  const oracle = await fetchOracleSet(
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
  const result = await findJobs(input, { provider });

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

  return {
    label: query.label,
    shape: query.shape,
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
  const commonRecall = common.length
    ? common.reduce((sum, r) => sum + (r.recall ?? 0), 0) / common.length
    : null;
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
  const only = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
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
      reports.push(await gradeQuery(query, suite, provider));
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
