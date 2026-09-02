/**
 * What the board cache costs, and whether it still earns its keep.
 *
 * An exhaustive sweep died of an out-of-memory abort at 24,400 of 93,308
 * boards. The cache was bounded at 40,000 *entries*, a bound it could not reach
 * because the heap filled first. This measures the alternatives on real boards
 * rather than arguing about them, because the trade is not one-dimensional: a
 * cache that holds nothing cannot OOM and cannot help either, and the whole
 * reason it exists is that re-reading the catalog for a second role costs
 * another ninety minutes.
 *
 * Two numbers decide it. **Retained bytes per board** says whether a full sweep
 * fits in the heap. **Second-search hit rate** says whether the cache still does
 * its job — a strategy that saves memory by forgetting everything scores
 * perfectly on the first and uselessly on the second.
 *
 *   node --expose-gc scripts/bench-board-cache-memory.mjs [boards] [strategy…]
 *
 * Network-bound: it reads real boards. 200 takes a couple of minutes.
 */
import { expandBoards } from "../dist/src/core/expandBoards.js";
import * as cache from "../dist/src/core/boardCache.js";
import { catalogBoards } from "../dist/src/core/catalog.js";

const HEAP_LIMIT_BYTES = (await import("node:v8")).getHeapStatistics().heap_size_limit;
const FULL_SWEEP_BOARDS = 93_308;

if (!global.gc) {
  console.error("Run with --expose-gc, or the numbers are garbage-collection noise.");
  process.exit(1);
}

const sampleSize = Number(process.argv[2]) || 200;

/**
 * Each strategy is a way of answering "what should a board cost to remember".
 * They are deliberately not all good ideas: the ones that lose the cache's
 * purpose are here to show what that costs.
 */
const STRATEGIES = {
  /** No cache at all. The floor for memory, and the ceiling for repeat cost. */
  off: { max_age_ms: 0, keep: null },

  /** What shipped: everything the board served, strings as they came. */
  raw: { max_age_ms: 30 * 60_000, keep: (p) => p, flatten: false },

  /** Everything the board served, strings copied free of their parents. */
  flat: { max_age_ms: 30 * 60_000, keep: (p) => p, flatten: true },

  /** Flat, and without the snippet — the largest field, and re-derivable. */
  slim: {
    max_age_ms: 30 * 60_000,
    flatten: true,
    keep: (postings) => postings.map(({ snippet, ...rest }) => rest),
  },

  /**
   * Flat, and dropping every posting the board served that is older than the
   * window. Keeps the cache small on boards with long histories, at the cost of
   * a second search for an older window having to re-read them.
   */
  fresh: {
    max_age_ms: 30 * 60_000,
    flatten: true,
    keep: (postings) => {
      const cutoff = Date.now() - 30 * 24 * 3600_000;
      return postings.filter((p) => !p.posted_at || Date.parse(p.posted_at) >= cutoff);
    },
  },
};

const chosen = process.argv.slice(3).filter((a) => a in STRATEGIES);
const running = chosen.length ? chosen : Object.keys(STRATEGIES);

const boards = catalogBoards({ country: "united states", limit: sampleSize * 2 }).boards ?? [];
const sample = boards.slice(0, sampleSize);
console.log(`sample: ${sample.length} real boards from the shipped catalog`);
console.log(`heap limit: ${(HEAP_LIMIT_BYTES / 1e9).toFixed(2)} GB\n`);

/** Heap actually retained, with collection forced either side. */
async function retained(fn) {
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const value = await fn();
  global.gc();
  return { bytes: process.memoryUsage().heapUsed - before, value };
}

const results = [];
for (const name of running) {
  const strategy = STRATEGIES[name];
  cache.resetBoardCache();
  cache.resetBoardCachePolicy();
  if (strategy.flatten !== undefined || strategy.keep) {
    cache.setBoardCachePolicy({
      flatten: strategy.flatten !== false,
      ...(strategy.keep ? { keep: strategy.keep } : {}),
    });
  }

  const first = await retained(() =>
    expandBoards({
      boards: sample,
      roles: ["QA Engineer"],
      freshness_hours: 72,
      max_age_ms: strategy.max_age_ms,
      defer_salary: true,
      limit: 0,
    }),
  );

  // The question the cache exists to answer: a second sweep, different role.
  // A hit here is ninety minutes not spent re-downloading the catalog.
  const before = cache.boardCacheStats();
  await expandBoards({
    boards: sample,
    roles: ["Product Manager"],
    freshness_hours: 72,
    max_age_ms: strategy.max_age_ms,
    defer_salary: true,
    limit: 0,
  });
  const after = cache.boardCacheStats();
  const asked = after.hits + after.misses - before.hits - before.misses;
  const hitRate = asked ? (after.hits - before.hits) / asked : 0;

  const perBoard = first.bytes / sample.length;
  results.push({
    name,
    perBoard,
    projected: perBoard * FULL_SWEEP_BOARDS,
    hitRate,
    jobs: first.value.jobs.length,
    held: after.bytes,
  });
}

const pad = (s, n) => String(s).padEnd(n);
console.log(
  pad("strategy", 10) + pad("per board", 12) + pad("full sweep", 13) +
  pad("fits heap", 11) + pad("2nd-search hits", 16) + "jobs found",
);
console.log("-".repeat(74));
for (const r of results) {
  console.log(
    pad(r.name, 10) +
    pad(`${(r.perBoard / 1024).toFixed(1)} KB`, 12) +
    pad(`${(r.projected / 1e9).toFixed(2)} GB`, 13) +
    pad(r.projected < HEAP_LIMIT_BYTES * 0.5 ? "yes" : "NO", 11) +
    pad(`${(r.hitRate * 100).toFixed(0)}%`, 16) +
    r.jobs,
  );
}
console.log(
  "\n'fits heap' allows half the limit for the sweep's own working set." +
  "\n'2nd-search hits' is the fraction of boards a different-role search answered from memory.",
);
