#!/usr/bin/env node
/**
 * Grades discovery *strategies* against each other on freshness.
 *
 * The question this answers is "which way of searching actually surfaces jobs
 * posted today?" — and it answers it with authoritative ATS timestamps rather
 * than opinion. Feed it the URLs each strategy produced; it reports how old
 * they really are, and how many are already closed.
 *
 * Usage:  node dist/scripts/bench.js strategies.json
 *
 * Input shape:
 *   { "strategies": [ { "label": "...", "note": "...", "urls": ["https://..."] } ] }
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { verifyJobs } from "../src/core/verifyJobs.js";
import { log } from "../src/log.js";

interface Strategy {
  label: string;
  note?: string;
  urls: string[];
}

interface Scored {
  label: string;
  note: string;
  submitted: number;
  live: number;
  dead: number;
  undated: number;
  /** Ages in days of every live, dated posting. */
  ages: number[];
}

const DAY_MS = 86_400_000;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const fmtDays = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)}d`);
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : "—");

async function score(strategy: Strategy, now: number): Promise<Scored> {
  log.info("benchmarking", strategy.label);
  // freshness_hours: 0 keeps everything, so we can see the real age spread
  // rather than only what survives a filter.
  const result = await verifyJobs({ urls: strategy.urls, freshness_hours: 0, limit: 200 });

  const ages: number[] = [];
  let undated = 0;
  for (const job of result.jobs) {
    if (!job.posted_at) {
      undated++;
      continue;
    }
    const stamp = Date.parse(job.posted_at);
    if (!Number.isNaN(stamp)) ages.push((now - stamp) / DAY_MS);
  }

  return {
    label: strategy.label,
    note: strategy.note ?? "",
    submitted: result.meta.submitted,
    live: result.jobs.length,
    dead: result.rejected.filter((r) => r.reason.includes("closed") || r.reason.startsWith("not live")).length,
    undated,
    ages,
  };
}

function render(scores: Scored[]): string {
  const lines: string[] = [
    "# Discovery strategy benchmark",
    "",
    `Generated ${new Date().toISOString()}`,
    "",
    "Ages come from authoritative ATS timestamps (Greenhouse `first_published`,",
    "Lever `createdAt`, Ashby `publishedAt`), not from any search engine's idea of",
    "recency. `fresh` is the only column that matters: it is the share of results a",
    "job seeker would actually consider new.",
    "",
    "| Strategy | found | live | dead | undated | **fresh <24h** | <7d | median age | oldest |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const s of scores) {
    const fresh = s.ages.filter((a) => a <= 1).length;
    const week = s.ages.filter((a) => a <= 7).length;
    lines.push(
      `| ${s.label} | ${s.submitted} | ${s.live} | ${s.dead} (${pct(s.dead, s.submitted)}) | ${s.undated} | ` +
        `**${fresh} (${pct(fresh, s.live)})** | ${week} (${pct(week, s.live)}) | ` +
        `${fmtDays(median(s.ages))} | ${fmtDays(s.ages.length ? Math.max(...s.ages) : null)} |`,
    );
  }

  lines.push("", "## Notes", "");
  for (const s of scores) if (s.note) lines.push(`- **${s.label}** — ${s.note}`);

  const best = [...scores].sort((a, b) => {
    const fa = a.live ? a.ages.filter((x) => x <= 1).length / a.live : 0;
    const fb = b.live ? b.ages.filter((x) => x <= 1).length / b.live : 0;
    return fb - fa;
  })[0];

  if (best) {
    const freshShare = best.live ? best.ages.filter((a) => a <= 1).length / best.live : 0;
    lines.push(
      "",
      freshShare > 0
        ? `Best on freshness: **${best.label}** (${pct(best.ages.filter((a) => a <= 1).length, best.live)} under 24h).`
        : "**No strategy surfaced anything under 24 hours.** That is the signature of a " +
            "relevance-ranked search: an old posting has had longer to accumulate the links " +
            "and engagement that ranking rewards, so age is anti-correlated with rank. No " +
            "amount of query rewriting fixes that — only a real recency filter does.",
    );
  }
  return lines.join("\n");
}

async function main() {
  const path = process.argv[2];
  if (!path) {
    process.stderr.write("usage: bench <strategies.json>\n");
    process.exit(2);
  }
  const suite = JSON.parse(readFileSync(resolve(path), "utf8")) as { strategies: Strategy[] };
  const now = Date.now();

  const scores: Scored[] = [];
  for (const strategy of suite.strategies) scores.push(await score(strategy, now));

  const report = render(scores);
  const out = resolve("bench-report.md");
  writeFileSync(out, `${report}\n`);
  process.stdout.write(`${report}\n\nWrote ${out}\n`);
}

main().catch((error) => {
  process.stderr.write(`bench failed: ${String(error)}\n`);
  process.exit(1);
});
