#!/usr/bin/env node
/**
 * How often a platform's boards actually carry a role, measured honestly.
 *
 * The family memory can be asked the same question and gives a wrong answer.
 * It records boards that were *read*, and boards are read in catalog order, so
 * a platform that sits early accumulates records for reasons that have nothing
 * to do with hiring. An ordering built on that density ranked Lever last of the
 * three platforms a random sample puts first.
 *
 * This is the unbiased version: draw a random sample of each platform's boards,
 * restricted to the industries the role's family already concentrates in, read
 * them once, and report the share that carry a match with a confidence
 * interval. Conditioning on industry is the point — most of the raw gap between
 * platforms is industry composition, and a source order that only restates the
 * industry order is the same signal counted twice.
 *
 *   npm run bench:sources -- --role "Software Engineer" --per 150
 *
 * A survey, not a benchmark: one pass, no repeated trials, and it should cost
 * the platforms accordingly. Roughly `per × sources` requests in total. Run it
 * by hand when the catalog is regenerated; never on a schedule, and never in CI.
 */
import { loadCatalog } from "../src/core/catalog.js";
import { expandBoards, boardFromUrl } from "../src/core/expandBoards.js";
import { industriesForFamily } from "../src/core/roleIndustries.js";
import { roleFamily } from "../src/core/roleSynonyms.js";
import type { BoardSource } from "../src/core/expandBoards.js";

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
}

const ROLE = arg("role", "Software Engineer");
const PER_SOURCE = Number(arg("per", "150"));
const FRESHNESS = Number(arg("freshness", "720"));
const SOURCES = arg("sources", "ashby,greenhouse,lever,smartrecruiters,bamboohr,workday,join").split(",");

/** Mulberry32, so a survey can be repeated against the same draw. */
function seeded(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = seeded(Number(arg("seed", "20260830")));
const catalog = loadCatalog();
const family = roleFamily(ROLE);
const industries = industriesForFamily(family);

if (!industries.size) {
  process.stderr.write(
    `"${ROLE}" maps to ${family ? `family "${family}", which has no industry hint` : "no known family"}. ` +
      "Without one there is no tier to condition on, and an unconditioned survey would measure " +
      "industry composition rather than the platform. Pick a role whose family concentrates.\n",
  );
  process.exit(2);
}

process.stdout.write(
  `role="${ROLE}"  family="${family}"  freshness=${FRESHNESS}h  sample=${PER_SOURCE}/source  ` +
    `industries=${industries.size}\n\n`,
);
process.stdout.write("| platform | sampled | boards with a match | hit rate | 95% CI |\n");
process.stdout.write("|---|---:|---:|---:|---|\n");

interface Row {
  source: string;
  n: number;
  k: number;
  p: number;
  lo: number;
  hi: number;
  throttled: number;
}
const rows: Row[] = [];

for (const source of SOURCES) {
  const pool = catalog.filter((row) => row.source === source && industries.has(row.industry));
  if (pool.length < 20) {
    process.stdout.write(`| ${source} | — | — | — | only ${pool.length} board(s) in hinted industries |\n`);
    continue;
  }
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const sample = shuffled.slice(0, Math.min(PER_SOURCE, shuffled.length));

  const result = await expandBoards({
    boards: sample.map(({ source: s, token }) => ({ source: s as BoardSource, token })),
    roles: [ROLE],
    freshness_hours: FRESHNESS,
    role_breadth: "broad",
    limit: 0,
    defer_salary: true,
    // Never reuse: a survey that answers from a cache measures the cache.
    max_age_ms: 0,
  });

  // A board counts once however many postings it carries. The question is
  // whether reading it was worth a request, not how prolific it is.
  const hit = new Set<string>();
  for (const job of result.jobs) {
    const ref = boardFromUrl(job.apply_url);
    if (ref) hit.add(`${ref.source}:${ref.token}`);
  }
  // A throttled platform answers for fewer of its boards, so its hit rate comes
  // back low for a reason that has nothing to do with hiring — which is exactly
  // the kind of biased estimate this survey exists to replace. Say so loudly
  // rather than publishing a depressed rate as if it were a measurement.
  const throttled = result.warnings.filter((w) => /429/.test(w));
  const n = sample.length;
  const k = hit.size;
  const p = k / n;
  const se = Math.sqrt((p * (1 - p)) / n);
  const lo = Math.max(0, p - 1.96 * se);
  const hi = Math.min(1, p + 1.96 * se);
  rows.push({ source, n, k, p, lo, hi, throttled: throttled.length });
  process.stdout.write(
    `| ${source} | ${n} | ${k} | ${(p * 100).toFixed(1)}% | ${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}% |` +
      `${throttled.length ? ` **THROTTLED — rate is a floor, not a measurement:** ${throttled[0]}` : ""}\n`,
  );
}

const spoiled = rows.filter((r) => r.throttled);
if (spoiled.length) {
  process.stdout.write(
    `\n**${spoiled.map((r) => r.source).join(", ")} returned HTTP 429 during this survey.** Those rates are ` +
      "lower bounds, not measurements — rerun after a pause, or with a smaller `--per`, before ranking on them.\n",
  );
}

if (rows.length > 1) {
  const sorted = [...rows].sort((a, b) => b.p - a.p);
  const best = sorted[0]!;
  const worst = sorted[sorted.length - 1]!;
  process.stdout.write(
    `\nSpread inside the industry tier: ${(best.p / Math.max(1e-9, worst.p)).toFixed(1)}x ` +
      `(${best.source} ${(best.p * 100).toFixed(1)}% vs ${worst.source} ${(worst.p * 100).toFixed(1)}%).\n`,
  );
  const tied = sorted.filter((r) => r.hi >= best.lo).map((r) => r.source);
  process.stdout.write(
    `Indistinguishable from the best at 95%: ${tied.join(", ")}. ` +
      "Platforms inside one band should be interleaved, not ordered against each other — " +
      "a strict order over a slice puts the whole early sweep on one platform.\n",
  );
}
