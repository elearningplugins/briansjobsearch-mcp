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
/**
 * Each strategy is a way of answering "what should a board cost to remember".
 * They are deliberately not all good ideas: the ones that lose the cache's
 * purpose are here to show what that costs.
 *
 * These used to pass `flatten`, which the cache no longer has — entries are
 * stored as compressed JSON, and a Buffer cannot point into the document it was
 * parsed from, so flattening has nothing left to do. An unknown option is
 * ignored rather than rejected, so `raw` and `flat` were quietly running the
 * same configuration and their comparison meant nothing.
 *
 * `raw` therefore means uncompressed JSON now, not live objects: the cache can
 * no longer hold objects at all, so there is no honest way to label a strategy
 * that way.
 */
const STRATEGIES = {
  /** No cache at all. The floor for memory, and the ceiling for repeat cost. */
  off: { max_age_ms: 0, keep: null },

  /** Serialized but not compressed — what the entries weigh before brotli. */
  raw: { max_age_ms: 30 * 60_000, keep: (p) => p, compress: false },

  /** What ships: compressed on the way in. */
  packed: { max_age_ms: 30 * 60_000, keep: (p) => p, compress: true },

  /** Packed, and without the snippet — the largest field, and re-derivable. */
  slim: {
    max_age_ms: 30 * 60_000,
    compress: true,
    keep: (postings) => postings.map(({ snippet, ...rest }) => rest),
  },

  /**
   * Packed, and dropping every posting the board served that is older than the
   * window. Keeps the cache small on boards with long histories, at the cost of
   * a second search for an older window having to re-read them.
   */
  fresh: {
    max_age_ms: 30 * 60_000,
    compress: true,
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

/**
 * Memory actually retained, with collection forced either side.
 *
 * `heapUsed` alone is not enough now that entries are Buffers: their bytes live
 * in ArrayBuffers, outside the JS heap. Measuring only the heap is what let a
 * version of this cache retain 16KB an entry while reporting tens of bytes —
 * the payload was tiny and the allocation under it was not, and nothing here
 * could see the difference.
 */
async function retained(fn) {
  global.gc();
  const m0 = process.memoryUsage();
  const value = await fn();
  global.gc();
  const m1 = process.memoryUsage();
  return {
    bytes: m1.heapUsed - m0.heapUsed + (m1.arrayBuffers - m0.arrayBuffers),
    value,
  };
}

const results = [];
for (const name of running) {
  const strategy = STRATEGIES[name];
  cache.resetBoardCache();
  cache.resetBoardCachePolicy();
  if (strategy.compress !== undefined || strategy.keep) {
    cache.setBoardCachePolicy({
      compress: strategy.compress !== false,
      ...(strategy.keep ? { keep: strategy.keep } : {}),
    });
  }

  const firstRun = await expandBoards({
    boards: sample,
    roles: ["QA Engineer"],
    freshness_hours: 72,
    max_age_ms: strategy.max_age_ms,
    defer_salary: true,
    limit: 0,
  });

  /**
   * What the cache holds, measured by letting go of it.
   *
   * Measuring across the fetch instead — which this did — reports the sweep's
   * whole transient working set: response bodies, parse intermediates, whatever
   * the collector happened not to have run on yet. At 200 boards that produced
   * 88KB a board for the strategy with no cache at all, and negative numbers
   * for the ones with a cache, which is a measurement saying nothing.
   *
   * Dropping the cache and taking the difference isolates it, because the
   * entries are the only thing that goes away.
   */
  const first = await (async () => {
    global.gc(); global.gc();
    const m0 = process.memoryUsage();
    cache.resetBoardCache();
    global.gc(); global.gc();
    const m1 = process.memoryUsage();
    const bytes =
      m0.heapUsed - m1.heapUsed + (m0.arrayBuffers - m1.arrayBuffers);
    // Put it back: the second-search leg below is the point of the cache.
    await expandBoards({
      boards: sample,
      roles: ["QA Engineer"],
      freshness_hours: 72,
      max_age_ms: strategy.max_age_ms,
      defer_salary: true,
      limit: 0,
    });
    return { bytes: Math.max(0, bytes), value: firstRun };
  })();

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
