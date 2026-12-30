#!/usr/bin/env node
import { findJobs, MAX_LIMIT } from "../core/findJobs.js";
import { SOURCES, DEFAULT_SOURCES } from "../core/sources.js";
import { buildQueries } from "../core/queries.js";
import { selectRoutes } from "../core/routeRegistry.js";
import { buildSearchPlan } from "../core/searchPlan.js";
import { verifyJobs } from "../core/verifyJobs.js";
import { expandBoards, boardFromUrl } from "../core/expandBoards.js";
import { scanSite } from "../core/siteScan.js";
import { expandCareerPage } from "../core/careerPage.js";
import { CLI_SWEEP_BUDGET_MS, catalogSweep } from "../core/catalogSweep.js";
import { skippedBoardsCsv } from "../core/skippedBoards.js";
import { readLearned, learnedContribution } from "../core/learnedBoards.js";
import { contributionReport } from "../core/catalogReport.js";
import { spawnSync } from "node:child_process";
import {
  catalogBoards,
  catalogIndustries,
  catalogMeta,
  countCatalog,
  shippedCatalog,
  lookupByName,
  careerUrl,
  CATALOG_LIMIT_MAX,
} from "../core/catalog.js";
import { renderReport, snapWindow, WINDOW_ORDER } from "../report/html.js";
import { packageVersion } from "../version.js";
import { boardsSummary } from "./boardsSummary.js";
import type { Sponsor } from "../report/types.js";
import { writeFileSync, readFileSync } from "node:fs";
import type { FindJobsInput } from "../core/types.js";
import {
  checkFlags,
  checkPositionals,
  CliUsageError,
  numberFlag,
  parseArgs,
  splitList,
  stringFlag,
  type Flags,
} from "./args.js";
import { expandInputFromFlags, remoteFlag } from "./inputs.js";

const USAGE = `bjs — Brian's Job Search, from the command line

Usage:
  bjs find --roles "Product Manager,Product Lead" [options]
  bjs plan --roles "Product Manager"           # print the search plan as JSON
  bjs verify --urls "https://...,https://..."   # or pipe URLs on stdin
  bjs expand --urls "https://jobs.ashbyhq.com/acme/..." --freshness 24
  bjs expand --companies "Second Nature" --roles "QA Engineer" --remote
  bjs expand --boards ashby:acme,greenhouse:globex --no-remote
  bjs catalog --sources ashby --country "united states" --industry "computer software"
  bjs catalog --company "Second Nature"        # board tokens without a search
  bjs scan numentica.com                       # which ATS does this company use?
  bjs sweep --roles "Performance Lab" --all    # read every catalogued board
  bjs page https://careers.deliveryhero.com/jobs --roles "Engineer"
  bjs report --in jobs.json --out report.html --title "QA" [--window 1|4|8|12|24|48|72|168|720|all]
  bjs sources
  bjs queries --roles "Product Manager"        # print the searches without running them

Options for \`find\`:
  --roles <a,b>          Required. Comma-separated job titles.
  --keywords <a,b>       Skills or domain terms. A job matching a role OR a keyword is kept, so this widens.
  --location <text>      e.g. "United States", "London".
  --remote               Include remote-focused results (default).
  --no-remote            Exclude them.
  --freshness <hours>    Default 24.
  --seniority <level>    intern|junior|mid|senior|lead|staff|director. Ranks that level first; others still appear.
  --sources <a,b>        Subset of ATS slugs (see \`bjs sources\`).
  --exclude <a,b>        Terms or companies to filter out.
  --limit <n>            Default 25, cap ${MAX_LIMIT}.
  --no-catalog           Search only; skip the shipped board catalog.
  --search-budget <ms>   How long web searching may spend. Default 20000.
  --catalog-budget <ms>  How long the catalog sweep may spend. Default 12000.
  --catalog-country <t>  e.g. "united states". Narrows the catalog slice.
  --catalog-industry <t> e.g. "computer software". Narrows it further.
  --include-unclassified Keep catalog boards with no recorded country or industry.
  --json                 Print the raw result object instead of a readable list.

Options for \`sweep\`:
  --roles <a,b>          Required. Titles to match, all words of one term.
  --all                  Read every board in the slice, ignoring any budget.
                         The full catalog can take over an hour; results stream
                         as they are found. Without it, a one-minute sample.
                         The sweep sends ATS requests from this machine. If an
                         ATS throttles that activity, other visits from the
                         same network may briefly be slowed or refused. It does
                         not automate or send requests through your browser.
  --sources <a,b>        Limit to these platforms.
  --country <t>          e.g. "united states".
  --industry <t>         e.g. "computer software".
  --concurrency <n>      Pages read at once. Default 4, cap 16.
  --offset <n>           Resume a sweep that was interrupted.
  --freshness <hours>    Default 24. Use a wide window to hunt a title.
  --widen                Also match adjacent titles.
  --remote / --no-remote Keep only remote, or only non-remote, postings.
  --skipped <file.csv>   Write the boards with no full read (unreadable, read
                         in part, or still rate-limited) and why, as a CSV.

Options for \`verify\`:
  --urls <a,b>           Posting URLs (also read from stdin or as arguments).
  --limit <n>            Jobs returned. Default 25, cap 100; a warning says when more were found.
  --freshness <hours>    Default 24. 0 turns the age cutoff off.
  --drop-undated         Leave out postings with no date.
  --no-liveness          Skip the check that each link still works.
  --exclude <a,b>        Terms or companies to filter out.

Options for \`expand\`:
  --urls <a,b>           Posting or board URLs (also read from stdin or as arguments).
  --boards <s:t,...>     Boards as source:token, e.g. ashby:acme.
  --companies <a,b>      Employer names to resolve to boards.
  --roles, --keywords, --exclude, --location, --freshness, --limit, --remote,
  --no-remote            Filters, as expand_boards takes them over MCP. --keywords widens: a job
                         matching a role OR a keyword is kept.
  --role-breadth <b>     near|broad. How far --roles reaches into adjacent titles.
  --no-widen             Match only the titles given (widen_roles: false).
  --drop-undated         Leave out postings with no date (include_undated: false).

Options for \`catalog\`:
  --sources <a,b>        ATS platforms to draw boards from.
  --country <text>       e.g. "united states".
  --industry <text>      e.g. "computer software". Omit and a slice over 1000
                         boards serves one page only, unless --allow-unfiltered.
  --company <name>       Look one employer up by name instead of filtering.
  --limit <n>            Boards per page. Default 50, cap ${CATALOG_LIMIT_MAX}.
  --offset <n>           Where the page starts; use next_offset from the last one.
  --industries           List the industries in the slice instead of the boards.
  --export-learned       Write the boards you have learned that the shipped
                         catalog lacks, for contributing back. Names the
                         companies you reached: read it before sharing.
  --report               Print those boards as an issue body, ready to paste.
  --file-issue <repo>    Open it as a GitHub issue, e.g. --file-issue
                         elearningplugins/briansjobsearch-mcp. Prints the body
                         and asks first, because it posts publicly.
  --json                 Print the raw page object.

Environment:
  SERPER_API_KEY   Optional. Uses serper.dev (Google) instead of DuckDuckGo.
  BJS_LOG_LEVEL    silent|error|warn|info|debug. Logs go to stderr.
`;

const SENIORITY = ["intern", "junior", "mid", "senior", "lead", "staff", "director"] as const;

function inputFromFlags(flags: Flags): FindJobsInput {
  const roles = splitList(flags.roles, "roles");
  if (!roles?.length) throw new CliUsageError("--roles is required");
  const seniority = stringFlag(flags, "seniority");
  if (seniority !== undefined && !(SENIORITY as readonly string[]).includes(seniority)) {
    throw new CliUsageError(`--seniority must be one of ${SENIORITY.join("|")}, got "${seniority}"`);
  }
  return {
    roles,
    keywords: splitList(flags.keywords, "keywords"),
    location: stringFlag(flags, "location"),
    remote: remoteFlag(flags),
    freshness_hours: numberFlag(flags, "freshness", { min: 1, max: 24 * 365, integer: true }),
    seniority: seniority as FindJobsInput["seniority"],
    sources: splitList(flags.sources, "sources"),
    exclude: splitList(flags.exclude, "exclude"),
    limit: numberFlag(flags, "limit", { min: 1, max: MAX_LIMIT, integer: true }),
    use_catalog: flags["no-catalog"] ? false : undefined,
    search_budget_ms: numberFlag(flags, "search-budget", { min: 1, max: 3_600_000, integer: true }),
    catalog_budget_ms: numberFlag(flags, "catalog-budget", { min: 1, max: 120_000, integer: true }),
    catalog_country: stringFlag(flags, "catalog-country"),
    catalog_industry: stringFlag(flags, "catalog-industry"),
    ...(flags["include-unclassified"] ? { catalog_include_unclassified: true } : {}),
  };
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

/** The report offers fixed windows; another value is refused rather than quietly shown as a wider one. */
function reportWindowFlag(value: string): ReturnType<typeof snapWindow> {
  const offered: string[] = WINDOW_ORDER;
  if (!offered.includes(value))
    throw new CliUsageError(`--window must be one of ${offered.join(", ")}, got "${value}"`);
  return snapWindow(value);
}

function renderJobs(jobs: Awaited<ReturnType<typeof findJobs>>["jobs"]): string {
  const lines: string[] = [];
  if (!jobs.length) lines.push("No live postings found.");

  jobs.forEach((job, index) => {
    const when = job.posted_at ? `${job.posted_at} (${job.freshness_confidence} confidence)` : "posted date unknown";
    lines.push(`${index + 1}. ${job.title} — ${job.company}`);
    lines.push(`   ${job.location || "location not stated"}${job.remote ? " · remote" : ""} · ${job.source} · ${when}`);
    lines.push(`   ${job.apply_url}`);
    if (job.snippet) lines.push(`   ${job.snippet.slice(0, 160)}`);
    lines.push("");
  });
  return lines.join("\n");
}

function render(result: Awaited<ReturnType<typeof findJobs>>): string {
  const lines: string[] = [renderJobs(result.jobs)];

  if (result.warnings.length) {
    lines.push("Warnings:");
    for (const warning of result.warnings) lines.push(`  - ${warning}`);
    lines.push("");
  }
  const c = result.meta.counts;
  const cat = result.meta.catalog;
  if (cat) {
    lines.push(
      `catalog: ${boardsSummary(cat)} over ${cat.pages} page(s) in ${cat.elapsed_ms}ms, ` +
        `${cat.jobs_found} job(s)${cat.exhausted ? ", every board tried" : ", budget reached"}`,
    );
  }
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
  if (command && ["--version", "-v", "version"].includes(command)) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  if (!command || ["help", "--help", "-h"].includes(command) || rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(USAGE);
    return;
  }
  const parsed = parseArgs(rest);
  const { flags, positionals } = parsed;
  checkFlags(command, flags);
  checkPositionals(command, parsed);
  // A mistyped platform otherwise drops out silently, leaving a narrower or empty search that still exits 0.
  const unknownSources = selectRoutes(splitList(flags.sources, "sources")).unknown;
  if (unknownSources.length) {
    throw new CliUsageError(
      `--sources names ${unknownSources.join(", ")}, which is not a platform; see \`bjs sources\``,
    );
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

  if (command === "report") {
    // Checked before the input is read, so a mistyped window is named rather than surfacing as a parse error.
    const window = typeof flags.window === "string" ? reportWindowFlag(flags.window) : undefined;
    if (typeof flags.in !== "string" && process.stdin.isTTY) {
      throw new CliUsageError("report needs --in <jobs.json> or the JSON on stdin");
    }
    const raw = typeof flags.in === "string" ? readFileSync(flags.in, "utf8") : await readStdin();
    if (!raw.trim()) throw new CliUsageError("report needs --in <jobs.json> or the JSON on stdin; none was given");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new CliUsageError(`report input is not JSON: ${(error as Error).message}`);
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { jobs?: unknown } | null)?.jobs;
    // A file with no job list at all is a wrong file, not an empty search, so it is named rather than rendered as nothing.
    if (!Array.isArray(list)) {
      throw new CliUsageError(
        'report input has no jobs: give a JSON array of jobs or an object with a "jobs" array, as `bjs find --json` writes',
      );
    }
    const jobs = list as Parameters<typeof renderReport>[0]["jobs"];
    if (!jobs.length) process.stderr.write("warning: the input lists no jobs, so the report is empty\n");

    const html = renderReport({
      jobs,
      title: typeof flags.title === "string" ? flags.title : undefined,
      // Open on the window the search actually used, or the page loads empty.
      window,
      query: typeof flags.query === "string" ? flags.query : undefined,
      // A local file the operator wrote; it is trusted as far as its shape goes.
      sponsors:
        typeof flags.sponsors === "string"
          ? (JSON.parse(readFileSync(flags.sponsors, "utf8")) as Sponsor[])
          : undefined,
    });

    const out = typeof flags.out === "string" ? flags.out : "report.html";
    writeFileSync(out, html);
    process.stderr.write(`wrote ${out} (${jobs.length} jobs)\n`);
    return;
  }

  if (command === "sweep") {
    const roles = splitList(flags.roles, "roles");
    if (!roles?.length) {
      process.stderr.write("error: sweep needs --roles\n");
      process.exit(2);
    }
    const started = Date.now();
    // Ctrl-C keeps what was found on screen; this says how far the sweep got and where --offset picks it up.
    const startOffset = numberFlag(flags, "offset", { min: 0, integer: true }) ?? 0;
    let reached: { boards_read: number; slice_total: number; jobs: number; resume_offset?: number } | undefined;
    const interrupted = () => {
      const where = reached
        ? `read ${reached.boards_read} of ${reached.slice_total} board(s)${startOffset ? ` starting at offset ${startOffset}` : ""}, ${reached.jobs} match(es)` +
          (reached.resume_offset !== undefined && reached.resume_offset < reached.slice_total
            ? `; resume with --offset ${reached.resume_offset} and the same options`
            : "")
        : "before the first page of boards finished";
      process.stderr.write(`\nInterrupted: ${where}.\n`);
      process.exit(130);
    };
    process.once("SIGINT", interrupted);
    const result = await catalogSweep(
      {
        roles,
        sources: splitList(flags.sources, "sources"),
        country: typeof flags.country === "string" ? flags.country : undefined,
        industry: typeof flags.industry === "string" ? flags.industry : undefined,
        freshness_hours: numberFlag(flags, "freshness", { min: 1, integer: true }),
        exhaustive: Boolean(flags.all),
        budget_ms: CLI_SWEEP_BUDGET_MS,
        concurrency: numberFlag(flags, "concurrency", { min: 1, max: 16, integer: true }) ?? 4,
        start_offset: startOffset || undefined,
        limit: numberFlag(flags, "limit", { min: 1, integer: true }) ?? 200,
        remote: remoteFlag(flags),
        widen_roles: Boolean(flags.widen),
      },
      undefined,
      {
        // A sweep of the whole catalog runs for the better part of an hour.
        // Results that arrive only at the end are results nobody watches.
        onJob: (job) =>
          process.stdout.write(
            `${(job.posted_at ?? "undated").slice(0, 10)}  ${job.source.padEnd(16)} ${job.company.slice(0, 28).padEnd(30)} ${job.title}\n    ${job.apply_url}\n`,
          ),
        onProgress: ({ boards_read, slice_total, jobs, phase, resume_offset }) => {
          if (!phase) reached = { boards_read, slice_total, jobs, resume_offset };
          if (phase) {
            process.stderr.write(`  … ${phase}\n`);
            return;
          }
          if (boards_read % 2000 !== 0) return;
          const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
          process.stderr.write(
            `  … ${boards_read}/${slice_total} boards, ${jobs} found, ${secs}s, ${Math.round(boards_read / secs)}/s\n`,
          );
        },
        // Live, for the same reason the jobs are. A warning that explains a
        // quiet hour is worth having during the hour.
        onWarning: (warning) => process.stderr.write(`  ! ${warning}\n`),
      },
    );
    process.off("SIGINT", interrupted);
    const m = result.meta;
    process.stderr.write(
      `${boardsSummary(m)} in ${Math.round(m.elapsed_ms / 1000)}s — ` +
        `${result.jobs.length} match(es)${m.exhausted ? ", every board tried" : ", stopped early"}\n`,
    );
    // Warnings are printed by onWarning as they happen, not replayed here.
    if (typeof flags.skipped === "string") {
      writeFileSync(flags.skipped, skippedBoardsCsv(result.skipped));
      process.stderr.write(`wrote ${flags.skipped} (${result.skipped.length} board(s) with no full read)\n`);
    } else if (result.skipped.length) {
      process.stderr.write(
        `${result.skipped.length} board(s) had no full read; add --skipped <file.csv> to list them with the reason for each.\n`,
      );
    }
    return;
  }

  if (command === "page") {
    const urls = [...(splitList(flags.urls, "urls") ?? []), ...positionals];
    if (!urls.length) {
      process.stderr.write("error: page needs one or more URLs\n");
      process.exit(2);
    }
    const results = await Promise.all(
      urls.map((u) =>
        expandCareerPage(u, {
          roles: splitList(flags.roles, "roles"),
          freshness_hours: numberFlag(flags, "freshness", { min: 1, integer: true }) ?? 24 * 365,
          follow: !flags["no-follow"],
          limit: numberFlag(flags, "limit", { min: 1, integer: true }),
        }),
      ),
    );
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    } else {
      for (const r of results) {
        process.stdout.write(
          `${r.meta.url}  seen=${r.meta.postings_seen} followed=${r.meta.pages_followed} in ${r.meta.elapsed_ms}ms\n`,
        );
        process.stdout.write(`${renderJobs(r.jobs)}\n`);
        for (const w of r.warnings) process.stdout.write(`  ! ${w}\n`);
      }
    }
    return;
  }

  if (command === "scan") {
    const sites = [...(splitList(flags.sites, "sites") ?? []), ...positionals];
    if (!sites.length) {
      process.stderr.write("error: scan needs one or more domains, e.g. `bjs scan numentica.com`\n");
      process.exit(2);
    }
    const results = await Promise.all(sites.map((site) => scanSite(site)));
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    } else {
      for (const r of results) {
        const found = r.boards.map((b) => `${b.source}:${b.token}`).join(", ") || "—";
        process.stdout.write(
          `${r.site.padEnd(34)} ${found}   (${r.meta.pages_read} page(s), ${r.meta.scripts_read} script(s), ${r.meta.elapsed_ms}ms)\n`,
        );
        for (const w of r.warnings) process.stdout.write(`  ! ${w}\n`);
      }
    }
    return;
  }

  if (command === "catalog") {
    if (flags.report || flags["file-issue"]) {
      const learned = readLearned();
      // Against the shipped rows, not the merged catalog, which already
      // contains everything this run learned.
      const shipped = shippedCatalog();
      const contribution = learnedContribution(learned, shipped);
      // Same write-up as the weekly refresh PR, so contributions and refreshes are reviewed alike.
      const report = contributionReport(contribution, {
        catalogVersion: catalogMeta().version,
        shipped,
        resolve: boardFromUrl,
      });
      if (!report) {
        process.stderr.write("nothing to contribute: every board you have reached is already in the catalog\n");
        return;
      }
      process.stdout.write(`${report.body}\n`);

      const repo = typeof flags["file-issue"] === "string" ? flags["file-issue"] : null;
      if (!repo) return;
      // Filing is a public, outward act, and the body names the companies
      // somebody searched. Printing it first and requiring --yes means nobody
      // posts their job hunt by running a command with the wrong flag.
      if (!flags.yes) {
        process.stderr.write(
          `\nThat body would be filed on ${repo} as "${report.title}". It names ${contribution.length} companies you reached.\n` +
            "Read it, then re-run with --yes to file it.\n",
        );
        return;
      }
      // No --label: GitHub drops labels from non-collaborators, so a workflow labels it from the body marker.
      const result = spawnSync(
        "gh",
        ["issue", "create", "--repo", repo, "--title", report.title, "--body", report.body],
        {
          encoding: "utf8",
        },
      );
      process.stderr.write(
        result.status === 0 ? `filed: ${result.stdout.trim()}\n` : `could not file: ${result.stderr}\n`,
      );
      if (result.status !== 0) process.exitCode = 1;
      return;
    }

    if (flags["export-learned"]) {
      // What this file contains is a list of companies you have looked at, so
      // it is written for you to read before you share it — never uploaded.
      const learned = readLearned();
      const contribution = learnedContribution(learned, shippedCatalog());
      const out = typeof flags.out === "string" ? flags.out : "learned-boards-contribution.json";
      writeFileSync(out, `${JSON.stringify(contribution, null, 2)}\n`);
      process.stderr.write(
        `wrote ${out}: ${contribution.length} board(s) the shipped catalog does not have, of ${learned.length} learned.\n` +
          "It names the companies whose boards you reached — read it before sharing it.\n" +
          "To contribute: `bjs catalog --file-issue elearningplugins/briansjobsearch-mcp` files these boards as an issue, and a maintainer folds them into the next release with `npm run catalog:promote -- <file>`.\n",
      );
      return;
    }

    if (typeof flags.company === "string") {
      const rows = lookupByName(flags.company);
      if (flags.json) {
        process.stdout.write(
          `${JSON.stringify(
            rows.map((r) => ({ ...r, career_url: careerUrl(r) })),
            null,
            2,
          )}\n`,
        );
      } else if (!rows.length) {
        // A miss is not a dead end: the catalog is partial by construction.
        process.stdout.write(
          `no catalogued board for "${flags.company}" — try \`bjs expand --companies "${flags.company}"\` or a search\n`,
        );
      } else {
        for (const row of rows)
          process.stdout.write(`${row.source.padEnd(16)} ${row.token.padEnd(28)} ${row.name} — ${careerUrl(row)}\n`);
        if (rows.length > 1)
          process.stdout.write(
            `! ${rows.length} boards share this name; they are different companies unless you know otherwise\n`,
          );
      }
      return;
    }

    const filter = {
      sources: splitList(flags.sources, "sources"),
      country: typeof flags.country === "string" ? flags.country : undefined,
      industry: typeof flags.industry === "string" ? flags.industry : undefined,
      limit: numberFlag(flags, "limit", { min: 0, integer: true }),
      offset: numberFlag(flags, "offset", { min: 0, integer: true }),
      allow_unfiltered: Boolean(flags["allow-unfiltered"]),
      include_unclassified: Boolean(flags["include-unclassified"]),
    };
    if (flags.industries) {
      for (const { industry, boards } of catalogIndustries(undefined, filter).slice(0, 40)) {
        process.stdout.write(`${String(boards).padStart(6)}  ${industry}\n`);
      }
      return;
    }
    const page = catalogBoards(filter);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(page, null, 2)}\n`);
    } else {
      if (!page.total)
        for (const { source, boards } of countCatalog()) process.stdout.write(`${source.padEnd(16)} ${boards}\n`);
      for (const row of page.rows)
        process.stdout.write(`${row.source.padEnd(16)} ${row.token.padEnd(28)} ${row.name}\n`);
      const meta = catalogMeta();
      process.stdout.write(
        `boards=${page.boards.length} of ${page.total} offset=${page.offset} next=${page.next_offset ?? "-"} catalog=${page.catalog_version} exported=${meta.generated_at?.slice(0, 10) ?? "-"}\n`,
      );
      for (const w of page.warnings) process.stdout.write(`  ! ${w}\n`);
    }
    return;
  }

  if (command === "expand") {
    // Stdin is read only when nothing named the boards, so `bjs expand --companies X` never waits on a terminal.
    const named = Boolean(flags.urls || flags.boards || flags.companies || positionals.length);
    const fromStdin =
      named || process.stdin.isTTY ? [] : (await readStdin()).split(/\s+/).filter((line) => /^https?:\/\//.test(line));
    const result = await expandBoards(expandInputFromFlags(flags, [...positionals, ...fromStdin]));
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderJobs(result.jobs)}\n`);
      const m = result.meta;
      process.stdout.write(
        `boards=${m.boards_expanded} postings=${m.postings_seen} fresh=${m.fresh} returned=${m.returned} in ${m.elapsed_ms}ms\n`,
      );
      for (const w of result.warnings) process.stdout.write(`  ! ${w}\n`);
    }
    return;
  }

  if (command === "verify") {
    const fromFlag = [...(splitList(flags.urls, "urls") ?? []), ...positionals];
    // Reading stdin makes `bjs plan ... | your-search | bjs verify` possible.
    const fromStdin =
      fromFlag.length || process.stdin.isTTY
        ? []
        : (await readStdin()).split(/\s+/).filter((line) => /^https?:\/\//.test(line));
    const urls = [...fromFlag, ...fromStdin];
    if (!urls.length) {
      process.stderr.write("error: verify needs --urls or URLs on stdin\n");
      process.exit(2);
    }
    const result = await verifyJobs({
      urls,
      freshness_hours: numberFlag(flags, "freshness", { min: 0, integer: true }),
      require_live: flags["no-liveness"] ? false : undefined,
      drop_undated: Boolean(flags["drop-undated"]),
      exclude: splitList(flags.exclude, "exclude"),
      limit: numberFlag(flags, "limit", { min: 1, max: 100, integer: true }),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderJobs(result.jobs)}\n`);
      if (result.rejected.length) {
        process.stdout.write("Rejected:\n");
        for (const item of result.rejected) process.stdout.write(`  - ${item.url} — ${item.reason}\n`);
        process.stdout.write("\n");
      }
      for (const warning of result.warnings) process.stdout.write(`  ! ${warning}\n`);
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
  if (error instanceof CliUsageError) {
    process.stderr.write(`error: ${error.message}\n\nRun \`bjs help\` for usage.\n`);
    process.exit(2);
  }
  process.stderr.write(`bjs failed: ${String(error)}\n`);
  process.exit(1);
});
