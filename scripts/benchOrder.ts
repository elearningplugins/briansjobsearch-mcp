#!/usr/bin/env node
/**
 * Which order of operations finds jobs fastest.
 *
 * The tool has several ways to reach a posting — a cross-company index, the
 * catalog, the boards a previous run learned — and the order they run in is a
 * guess. This measures it: many trials, each with a randomly drawn role and a
 * randomly drawn slice of the catalog, every strategy run against the same
 * draw under the same budget.
 *
 * Randomised because a single trial measures the draw rather than the
 * strategy. "QA on the Ashby software slice" is one question, and a strategy
 * tuned to it says nothing about the next one.
 *
 *   npm run bench:order -- --trials 12 --budget 20000
 *
 * Reported per strategy: how often it found anything, how long the first job
 * took, and how many it found inside the budget. Time-to-first-job is the one
 * that matters — a person watching results wants the first one quickly, not a
 * complete answer eventually.
 *
 * **Nothing here writes to the family memory.** A sweep normally records the
 * boards it matched, and this runs several strategies against the same draw
 * back to back: strategy 1 would record the boards it found and strategies 3
 * and 5 would then read them back as things they "already knew", so the memory
 * would look most valuable in exactly the trials where it had just been handed
 * the answer. The number that bug inflates — "known boards first" against
 * "catalog order" — is the number this benchmark exists to produce. Every
 * strategy therefore gets a no-op recorder, and the on-disk memory is read once
 * per family and held, so it is identical for every strategy and every trial.
 */
import { catalogBoards } from "../src/core/catalog.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { boardsForFamily } from "../src/core/familyMemory.js";
import { roleFamily } from "../src/core/roleSynonyms.js";
import type { Job } from "../src/core/types.js";

const ROLES = [
  "QA Engineer",
  "Software Engineer",
  "Product Manager",
  "Data Engineer",
  "Site Reliability Engineer",
  "Technical Writer",
  "Security Engineer",
  "Machine Learning Engineer",
  "Solutions Architect",
  "Engineering Manager",
];
const SOURCES = ["ashby", "greenhouse", "lever", "smartrecruiters", "workable", "recruitee", "teamtailor", "breezy"];
const INDUSTRIES = [undefined, "computer software", "information technology and services", "internet"];

function arg(name: string, fallback: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at >= 0 ? Number(process.argv[at + 1]) : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
}

const TRIALS = arg("trials", 10);
const BUDGET = arg("budget", 20_000);

interface Outcome {
  found: number;
  firstMs: number | null;
  elapsed: number;
  boardsRead: number;
}

interface Strategy {
  name: string;
  run: (trial: Trial, note: (job: Job) => void) => Promise<{ boardsRead: number }>;
}

interface Trial {
  role: string;
  sources: string[];
  industry?: string;
}

/** One draw: a role, a couple of platforms, sometimes an industry. */
function drawTrial(random: () => number): Trial {
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  return {
    role: pick(ROLES),
    sources: [pick(SOURCES), pick(SOURCES)].filter((v, i, a) => a.indexOf(v) === i),
    industry: pick(INDUSTRIES),
  };
}

/**
 * The family memory as it stood when the benchmark started, read once.
 *
 * Held rather than re-read so that a trial late in the run meets the same
 * memory as the first one. Nothing in this script adds to it.
 */
const knownCache = new Map<string, Set<string>>();
function knownFor(family: string | null): Set<string> {
  if (!family) return new Set<string>();
  let boards = knownCache.get(family);
  if (!boards) {
    boards = boardsForFamily(family);
    knownCache.set(family, boards);
  }
  return boards;
}

/**
 * `remember: false` turns the family memory off for a run, which is the only
 * way to measure what it is worth: the sweep consults it by default, so a
 * "with memory" and a "without memory" strategy would otherwise be the same
 * code and the comparison would be between two identical things.
 */
const sweep = (trial: Trial, note: (job: Job) => void, extra: Record<string, unknown> = {}, remember = true) =>
  catalogSweep(
    {
      roles: [trial.role],
      sources: trial.sources,
      industry: trial.industry,
      freshness_hours: 24 * 30,
      budget_ms: BUDGET,
      concurrency: 6,
      limit: 100,
      ...extra,
    },
    undefined,
    {
      onJob: note,
      // Never write. See the note at the top: a benchmark that records what it
      // found is a benchmark that measures its own earlier strategies.
      recordFamily: () => {},
      knownForFamily: remember ? knownFor : () => new Set<string>(),
    },
  ).then((r) => ({ boardsRead: r.meta.boards_read }));

const STRATEGIES: Strategy[] = [
  {
    // The baseline: catalog order, nothing remembered.
    name: "catalog sweep, catalog order",
    run: (trial, note) => sweep(trial, note, {}, false),
  },
  {
    // What deep_sweep does: the cross-company indexes first.
    name: "vendor index, then catalog",
    run: async (trial, note) => {
      const vendor = await vendorSearch({
        roles: [trial.role],
        freshness_hours: 24 * 30,
        widen_roles: false,
        limit: 100,
      });
      for (const job of vendor.jobs) note(job);
      return sweep(trial, note, {}, false);
    },
  },
  {
    // Everything at once: the index, then the catalog with memory.
    name: "vendor index, then known-first catalog",
    run: async (trial, note) => {
      const vendor = await vendorSearch({
        roles: [trial.role],
        freshness_hours: 24 * 30,
        widen_roles: false,
        limit: 100,
      });
      for (const job of vendor.jobs) note(job);
      return sweep(trial, note, {}, true);
    },
  },
  {
    name: "vendor index only",
    run: async (trial, note) => {
      const vendor = await vendorSearch({
        roles: [trial.role],
        freshness_hours: 24 * 30,
        widen_roles: false,
        limit: 100,
      });
      for (const job of vendor.jobs) note(job);
      return { boardsRead: 0 };
    },
  },
  {
    // The same sweep, but reading boards known to carry this family first.
    name: "catalog sweep, known boards first",
    run: (trial, note) => sweep(trial, note, {}, true),
  },
  {
    // Narrow before broad: the industry slice, then everything.
    name: "industry slice, then unfiltered",
    run: async (trial, note) => {
      if (trial.industry) await sweep(trial, note, { budget_ms: Math.round(BUDGET / 2) }, false);
      return sweep({ ...trial, industry: undefined }, note, { budget_ms: Math.round(BUDGET / 2) }, false);
    },
  },
];

/** Mulberry32: a small seeded PRNG, so a run can be repeated exactly. */
function seeded(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = seeded(arg("seed", 20260826));
const results = new Map<string, Outcome[]>(STRATEGIES.map((s) => [s.name, []]));

for (let trial = 0; trial < TRIALS; trial++) {
  const draw = drawTrial(random);
  const slice = catalogBoards({ sources: draw.sources, industry: draw.industry, limit: 1 });
  const family = roleFamily(draw.role);
  process.stderr.write(
    `trial ${trial + 1}/${TRIALS}: "${draw.role}" on ${draw.sources.join("+")}` +
      `${draw.industry ? ` × ${draw.industry}` : ""} — ${slice.total} boards, ` +
      `${family ? boardsForFamily(family).size : 0} known for "${family ?? "no family"}"\n`,
  );

  for (const strategy of STRATEGIES) {
    // Every strategy meets the same trial cold, or the one that ran first
    // would look slow and the rest would look instant.
    resetBoardCache();
    const started = Date.now();
    let first: number | null = null;
    const seen = new Set<string>();
    const note = (job: Job) => {
      if (seen.has(job.id)) return;
      seen.add(job.id);
      if (first === null) first = Date.now() - started;
    };
    try {
      const { boardsRead } = await strategy.run(draw, note);
      results.get(strategy.name)!.push({ found: seen.size, firstMs: first, elapsed: Date.now() - started, boardsRead });
    } catch (error) {
      process.stderr.write(`  ${strategy.name} failed: ${String(error)}\n`);
      results.get(strategy.name)!.push({ found: 0, firstMs: null, elapsed: Date.now() - started, boardsRead: 0 });
    }
  }
}

function median(values: number[]): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const width = Math.max(...STRATEGIES.map((s) => s.name.length));
console.log(`\n${TRIALS} trials, ${(BUDGET / 1000).toFixed(0)}s budget each\n`);
console.log(
  `${"strategy".padEnd(width)}  ${"found".padStart(6)}  ${"median 1st".padStart(11)}  ${"any".padStart(5)}  ${"boards".padStart(7)}`,
);
for (const strategy of STRATEGIES) {
  const outcomes = results.get(strategy.name)!;
  const firsts = outcomes.map((o) => o.firstMs).filter((v): v is number => v !== null);
  const anyRate = outcomes.filter((o) => o.found > 0).length / Math.max(1, outcomes.length);
  console.log(
    `${strategy.name.padEnd(width)}  ${median(outcomes.map((o) => o.found))
      .toFixed(0)
      .padStart(6)}  ` +
      `${(firsts.length ? `${(median(firsts) / 1000).toFixed(1)}s` : "—").padStart(11)}  ` +
      `${`${Math.round(anyRate * 100)}%`.padStart(5)}  ${median(outcomes.map((o) => o.boardsRead))
        .toFixed(0)
        .padStart(7)}`,
  );
}
console.log("\nfound and boards are medians across trials; 'any' is the share of trials that found at least one job.");
