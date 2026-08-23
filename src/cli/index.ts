#!/usr/bin/env node
import { findJobs, MAX_LIMIT } from "../core/findJobs.js";
import { SOURCES, DEFAULT_SOURCES } from "../core/sources.js";
import { buildQueries } from "../core/queries.js";
import { buildSearchPlan } from "../core/searchPlan.js";
import type { FindJobsInput } from "../core/types.js";

const USAGE = `bjs — Brian's Job Search, from the command line

Usage:
  bjs find --roles "Product Manager,Product Lead" [options]
  bjs plan --roles "Product Manager"           # print the search plan as JSON
  bjs sources
  bjs queries --roles "Product Manager"        # print the searches without running them

Options for \`find\`:
  --roles <a,b>          Required. Comma-separated job titles.
  --keywords <a,b>       Skills or domain terms.
  --location <text>      e.g. "United States", "London".
  --remote               Include remote-focused results (default).
  --no-remote            Exclude them.
  --freshness <hours>    Default 24.
  --seniority <level>    intern|junior|mid|senior|lead|staff|director
  --sources <a,b>        Subset of ATS slugs (see \`bjs sources\`).
  --exclude <a,b>        Terms or companies to filter out.
  --limit <n>            Default 25, cap ${MAX_LIMIT}.
  --json                 Print the raw result object instead of a readable list.

Environment:
  SERPER_API_KEY   Optional. Uses serper.dev (Google) instead of DuckDuckGo.
  BJS_LOG_LEVEL    silent|error|warn|info|debug. Logs go to stderr.
`;

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

const list = (value: unknown): string[] | undefined =>
  typeof value === "string" ? value.split(",").map((s) => s.trim()).filter(Boolean) : undefined;

function inputFromFlags(flags: Record<string, string | boolean>): FindJobsInput {
  const roles = list(flags.roles);
  if (!roles?.length) {
    process.stderr.write("error: --roles is required\n\n" + USAGE);
    process.exit(2);
  }
  return {
    roles,
    keywords: list(flags.keywords),
    location: typeof flags.location === "string" ? flags.location : undefined,
    remote: flags["no-remote"] ? false : flags.remote ? true : undefined,
    freshness_hours: flags.freshness ? Number(flags.freshness) : undefined,
    seniority: typeof flags.seniority === "string" ? flags.seniority : undefined,
    sources: list(flags.sources),
    exclude: list(flags.exclude),
    limit: flags.limit ? Number(flags.limit) : undefined,
  };
}

function render(result: Awaited<ReturnType<typeof findJobs>>): string {
  const lines: string[] = [];
  if (!result.jobs.length) lines.push("No live postings found.");

  result.jobs.forEach((job, index) => {
    const when =
      job.posted_at
        ? `${new Date(job.posted_at).toISOString()} (${job.freshness_confidence} confidence)`
        : "posted date unknown";
    lines.push(`${index + 1}. ${job.title} — ${job.company}`);
    lines.push(`   ${job.location || "location not stated"}${job.remote ? " · remote" : ""} · ${job.source} · ${when}`);
    lines.push(`   ${job.apply_url}`);
    if (job.snippet) lines.push(`   ${job.snippet.slice(0, 160)}`);
    lines.push("");
  });

  if (result.warnings.length) {
    lines.push("Warnings:");
    for (const warning of result.warnings) lines.push(`  - ${warning}`);
    lines.push("");
  }
  const c = result.meta.counts;
  lines.push(
    `provider=${result.meta.provider} sources=${result.meta.queried_sources.length} ` +
      `raw=${c.raw_hits} deduped=${c.after_dedupe} fresh=${c.after_freshness} live=${c.after_liveness} ` +
      `returned=${c.returned} in ${result.meta.elapsed_ms}ms`,
  );
  return lines.join("\n");
}

// A closed pipe (`bjs find | head`) is not an error worth a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseArgs(rest);

  if (!command || command === "help" || flags.help) {
    process.stdout.write(USAGE);
    return;
  }

  if (command === "sources") {
    for (const source of SOURCES) {
      const marks = [
        DEFAULT_SOURCES.includes(source.slug) ? "default" : "opt-in",
        source.structured ? "authoritative timestamp" : "",
      ].filter(Boolean);
      process.stdout.write(`${source.slug.padEnd(18)} ${source.label.padEnd(34)} ${marks.join(", ")}\n`);
    }
    return;
  }

  if (command === "plan") {
    process.stdout.write(`${JSON.stringify(buildSearchPlan(inputFromFlags(flags)), null, 2)}\n`);
    return;
  }

  if (command === "queries") {
    for (const query of buildQueries(inputFromFlags(flags))) {
      process.stdout.write(`[${query.source}] ${query.query}\n`);
    }
    return;
  }

  if (command === "find") {
    const result = await findJobs(inputFromFlags(flags));
    process.stdout.write(flags.json ? `${JSON.stringify(result, null, 2)}\n` : `${render(result)}\n`);
    return;
  }

  process.stderr.write(`unknown command: ${command}\n\n${USAGE}`);
  process.exit(2);
}

main().catch((error) => {
  process.stderr.write(`bjs failed: ${String(error)}\n`);
  process.exit(1);
});
