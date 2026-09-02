import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

import {
  BOARD_CACHE_MAX,
  BOARD_CACHE_MAX_BYTES,
  approximateBytes,
  resetBoardCachePolicy,
  setBoardCachePolicy,
  boardCacheStats,
  flatten,
  cachedPostings,
  cachedUnreachable,
  rememberPostings,
  rememberUnreachable,
  resetBoardCache,
} from "../src/core/boardCache.js";

const POSTINGS = [{ title: "QA Engineer", company: "Acme", location: "", posted_at: null, apply_url: "https://x/1", snippet: "" }];

test("a board read once is readable again without asking the network", () => {
  resetBoardCache();
  assert.equal(cachedPostings("ashby:acme", 60_000, 1_000), null, "nothing cached yet");
  rememberPostings("ashby:acme", POSTINGS, 1_000);
  assert.deepEqual(cachedPostings("ashby:acme", 60_000, 5_000), POSTINGS);
});

test("a cached board older than the caller allows is not served", () => {
  // The freshness promise lives here: a caller asking for live data gets it.
  resetBoardCache();
  rememberPostings("ashby:acme", POSTINGS, 1_000);
  assert.equal(cachedPostings("ashby:acme", 10_000, 20_000), null, "beyond the age asked for");
  assert.deepEqual(cachedPostings("ashby:acme", 30_000, 20_000), POSTINGS);
});

test("asking for zero age never uses the cache at all", () => {
  // expand_boards defaults to this, so "what went up in the last hour" is
  // never answered from memory.
  resetBoardCache();
  rememberPostings("ashby:acme", POSTINGS, 1_000);
  assert.equal(cachedPostings("ashby:acme", 0, 1_000), null);
});

test("an empty board caches as an answer, not as a miss", () => {
  // "This company has no openings" is a fact worth not re-fetching.
  resetBoardCache();
  rememberPostings("ashby:empty", [], 1_000);
  assert.deepEqual(cachedPostings("ashby:empty", 60_000, 2_000), []);
});

test("the cache reports what it saved, so a fast second search can say why", () => {
  resetBoardCache();
  rememberPostings("ashby:acme", POSTINGS, 1_000);
  cachedPostings("ashby:acme", 60_000, 2_000);
  cachedPostings("ashby:other", 60_000, 2_000);
  const stats = boardCacheStats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 1);
  assert.equal(stats.boards, 1);
});

test("the cache is bounded, and drops what was least recently used", () => {
  resetBoardCache();
  for (let i = 0; i < BOARD_CACHE_MAX + 50; i++) rememberPostings(`ashby:b${i}`, POSTINGS, 1_000 + i);
  assert.ok(boardCacheStats().boards <= BOARD_CACHE_MAX);
  assert.equal(cachedPostings("ashby:b0", 1e9, 2_000), null, "the oldest is gone");
  assert.deepEqual(cachedPostings(`ashby:b${BOARD_CACHE_MAX + 49}`, 1e9, 2_000), POSTINGS);
});

test("reading a board keeps it, so a board used every search is not evicted", () => {
  resetBoardCache();
  rememberPostings("ashby:kept", POSTINGS, 1_000);
  for (let i = 0; i < BOARD_CACHE_MAX; i++) {
    rememberPostings(`ashby:f${i}`, POSTINGS, 1_000 + i);
    // Touch the one we care about so it stays the most recently used.
    cachedPostings("ashby:kept", 1e9, 2_000);
  }
  assert.deepEqual(cachedPostings("ashby:kept", 1e9, 2_000), POSTINGS);
});

test("a board that could not be read is remembered too, but only briefly", () => {
  // Otherwise a second sweep re-times-out on every dead board, which is what
  // made one measured second search 14s instead of near-instant: 584 boards
  // came from memory and two dozen failures were retried at full timeout.
  resetBoardCache();
  rememberUnreachable("ashby:gone", 1_000);
  assert.equal(cachedUnreachable("ashby:gone", 5_000), true, "still known bad");
  assert.equal(cachedUnreachable("ashby:gone", 400_000), false, "long enough later, worth another try");
  assert.equal(cachedUnreachable("ashby:never-seen", 5_000), false);
});

test("a board known bad is not served as an empty board", () => {
  // "Could not read" and "no openings" are different answers, and the cache
  // must not blur them: an empty board is a fact about the company.
  resetBoardCache();
  rememberUnreachable("ashby:gone", 1_000);
  assert.equal(cachedPostings("ashby:gone", 60_000, 2_000), null);
});

test("reading a board successfully clears its failure", () => {
  resetBoardCache();
  rememberUnreachable("ashby:flaky", 1_000);
  rememberPostings("ashby:flaky", POSTINGS, 2_000);
  assert.equal(cachedUnreachable("ashby:flaky", 3_000), false);
  assert.deepEqual(cachedPostings("ashby:flaky", 60_000, 3_000), POSTINGS);
});

// --- Flattening, and the bound that actually protects the heap ---------------
// A sweep died of an out-of-memory abort at 24,400 boards against a cache
// bounded at 40,000 entries — a bound it could not reach, because the entries
// were not what they appeared to be. A 300-character snippet is a SlicedString
// carved out of the board's whole HTTP response, so keeping it kept the several
// hundred kilobytes it was cut from. Measured over 188 real boards: 38.0MB
// retained holding 1.0MB of postings.

test("flatten returns the same characters", () => {
  const posting = { title: "QA Engineer", snippet: "x".repeat(500), n: 7, ok: true, none: null };
  const copy = flatten(posting);
  assert.deepEqual(copy, posting);
});

test("flatten preserves text a UTF-8 round trip would corrupt", () => {
  // Scraped markup carries lone surrogates. Copying a string must not edit it.
  const lone = `a lone \uD800 surrogate, padded past the copy threshold`;
  assert.equal(flatten(lone), lone);
  assert.equal(flatten("emoji 😀 survives the copy too"), "emoji 😀 survives the copy too");
});

test("flatten reaches into arrays and nested objects", () => {
  const value = { jobs: [{ text: "y".repeat(40), meta: { note: "z".repeat(40) } }] };
  assert.deepEqual(flatten(value), value);
});

test("a flattened snippet no longer pins the document it came from", () => {
  // The bug itself, in miniature: slicing a large string yields a view onto it,
  // so the short result is as expensive to keep as the whole page.
  const document = "q".repeat(2_000_000);
  const sliced = document.slice(0, 300);
  const flat = flatten(sliced);
  assert.equal(flat, sliced, "same characters");
  // A flat copy is its own storage; approximateBytes charges for what is kept.
  assert.equal(approximateBytes(flat), 600);
});


/**
 * A payload the cache cannot shrink.
 *
 * Entries are stored brotli-compressed, and a run of one repeated character
 * compresses to almost nothing — so a fixture built from `"b".repeat(n)` no
 * longer weighs what the test means it to weigh, and the byte bound never
 * engages. Pseudo-random text keeps the bound under test rather than the
 * compressor.
 */
function incompressible(bytes: number, seed = "1"): string {
  // A hash chain: deterministic, so the test is repeatable, and without the
  // structure a compressor can exploit. An LCG is not good enough here — its
  // low bits cycle, and 204KB of it brotli'd down to 9.4KB, which quietly
  // turned this into a test of nothing.
  const parts: string[] = [];
  let block = createHash("sha256").update(seed).digest("hex");
  let total = 0;
  while (total < bytes) {
    parts.push(block);
    total += block.length;
    block = createHash("sha256").update(block).digest("hex");
  }
  return parts.join("").slice(0, bytes);
}

/** 400KB of it, compressing to ~200KB, so forty entries clear a 4MB budget. */
const BULK = incompressible(400_000);
const BULK_ALT = incompressible(400_000, "seven");

test("the cache is bounded by bytes, not only by entry count", () => {
  resetBoardCache();
  // Forty boards is nothing against BOARD_CACHE_MAX; 16MB of postings is a lot
  // against this budget. The count bound alone would keep every one of them,
  // which is exactly how a 40,000-entry bound let the heap fill first.
  setBoardCachePolicy({ maxBytes: 4 * 1024 * 1024 });
  try {
    const big = () => [{ snippet: BULK }];
    for (let i = 0; i < 40; i++) rememberPostings(`greenhouse:board-${i}`, big());
    const stats = boardCacheStats();
    assert.ok(stats.boards < 40, `evicted on bytes, kept ${stats.boards} of 40`);
    assert.ok(stats.bytes <= 4 * 1024 * 1024, "stays within the byte budget");
    assert.ok(BOARD_CACHE_MAX_BYTES > 0, "a shipped budget exists");
  } finally {
    resetBoardCachePolicy();
  }
});

test("evicting on bytes drops the oldest first", () => {
  resetBoardCache();
  setBoardCachePolicy({ maxBytes: 4 * 1024 * 1024 });
  const big = () => [{ snippet: BULK_ALT }];
  try {
    for (let i = 0; i < 40; i++) rememberPostings(`greenhouse:age-${i}`, big());
    // The newest survives; the first one in is long gone.
    assert.ok(cachedPostings("greenhouse:age-39", 60_000), "newest kept");
    assert.equal(cachedPostings("greenhouse:age-0", 60_000), null, "oldest evicted");
  } finally {
    resetBoardCachePolicy();
  }
});

test("byte accounting comes back to zero when the cache is cleared", () => {
  resetBoardCache();
  rememberPostings("greenhouse:acme", [{ title: "QA Engineer", snippet: "s".repeat(400) }]);
  assert.ok(boardCacheStats().bytes > 0);
  resetBoardCache();
  assert.equal(boardCacheStats().bytes, 0);
});

test("re-remembering a board replaces its byte cost rather than adding to it", () => {
  resetBoardCache();
  const postings = [{ snippet: "d".repeat(1000) }];
  rememberPostings("greenhouse:twice", postings);
  const once = boardCacheStats().bytes;
  rememberPostings("greenhouse:twice", postings);
  assert.equal(boardCacheStats().bytes, once, "counted once, not twice");
  assert.equal(boardCacheStats().boards, 1);
});

/**
 * `brotliCompressSync` returns a short Buffer that is a view onto its own
 * 16,384-byte scratch allocation, and every call gets a fresh one. Storing the
 * result as returned kept all 16KB per entry: 20,000 entries held 1.08MB of
 * logical bytes on 312.51MB of ArrayBuffers, and at the 40,000-entry bound that
 * is roughly 625MB while the byte counter read under 1MB — larger than the
 * objects this replaced, and invisible to every assertion that trusted
 * `byteLength`.
 *
 * Run in a subprocess, because the question is what is *retained* and only a
 * forced collection can answer it. Measured in-process without one, the scratch
 * buffers that have not been collected yet count as growth: 8.4MB for 4,000
 * entries against the 239 bytes each that survive a GC. The first version of
 * this test did exactly that, passed locally, and turned Node 24 CI red — a
 * test whose result depends on when the collector last ran.
 */
test("an entry does not retain the scratch buffer it was compressed into", () => {
  const moduleUrl = new URL("../src/core/boardCache.js", import.meta.url).href;
  const script = `
    const { rememberPostings, boardCacheStats } = await import(${JSON.stringify(moduleUrl)});
    const N = 4000;
    global.gc(); global.gc();
    const before = process.memoryUsage().arrayBuffers;
    for (let i = 0; i < N; i++) {
      rememberPostings("greenhouse:board-" + i, [{ title: "QA Engineer", company: "Acme", i }]);
    }
    global.gc(); global.gc();
    const grew = process.memoryUsage().arrayBuffers - before;
    process.stdout.write(JSON.stringify({ n: N, grew, counted: boardCacheStats().bytes }));
  `;
  const out = execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 60_000,
  });
  const { n, grew, counted } = JSON.parse(out) as { n: number; grew: number; counted: number };

  // Uncopied this is ~16KB an entry, 64MB at this count. Copied into the shared
  // pool it is a few hundred bytes, so 2KB leaves room for allocator slack
  // without leaving room for the bug.
  assert.ok(
    grew < n * 2_048,
    `retained ${(grew / 1048576).toFixed(1)}MB of ArrayBuffers for ${n} entries (${(grew / n).toFixed(0)}B each)`,
  );
  // And the counter must not be far under what is actually held.
  assert.ok(counted > 0);
  assert.ok(
    counted >= grew / 4,
    `the byte counter (${counted}) must not badly under-report what is retained (${grew})`,
  );
});

/**
 * The invariant the budget rests on: the counter may over-report, never under.
 *
 * A cache bound that under-counts is the one failure mode this must not have,
 * because the bound is what keeps a sweep inside its heap. A first version
 * calibrated the per-entry overhead from a single entry shape and under-counted
 * a ten-posting board by nearly six times — 329 bytes claimed against 1,928
 * retained — which the byte bound would have honoured right up to the abort.
 *
 * Three shapes, because the slack moves with the size of the entry.
 */
test("the byte counter never claims less than an entry actually retains", () => {
  const moduleUrl = new URL("../src/core/boardCache.js", import.meta.url).href;
  const script = `
    const { rememberPostings, boardCacheStats, resetBoardCache } = await import(${JSON.stringify(moduleUrl)});
    const shapes = {
      one:      { n: 2000, mk: (i) => [{ title: "QA", company: "A", i }] },
      ten:      { n: 2000, mk: (i) => Array.from({ length: 10 }, (_, j) => ({ title: "QA Engineer " + j, company: "Acme Corp", location: "Remote, United States", i })) },
      twoHundred:{ n: 300, mk: (i) => Array.from({ length: 200 }, (_, j) => ({ title: "Senior Software Engineer " + j, company: "Acme Corporation", location: "Remote, United States", apply_url: "https://job-boards.greenhouse.io/acme/jobs/" + j, i })) },
    };
    const out = {};
    for (const [name, { n, mk }] of Object.entries(shapes)) {
      resetBoardCache();
      global.gc(); global.gc();
      const m0 = process.memoryUsage();
      for (let i = 0; i < n; i++) rememberPostings("greenhouse:b" + i, mk(i));
      global.gc(); global.gc();
      const m1 = process.memoryUsage();
      out[name] = {
        real: (m1.heapUsed - m0.heapUsed) + (m1.arrayBuffers - m0.arrayBuffers),
        counted: boardCacheStats().bytes,
      };
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const measured = JSON.parse(
    execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 120_000,
    }),
  ) as Record<string, { real: number; counted: number }>;

  for (const [shape, { real, counted }] of Object.entries(measured)) {
    assert.ok(
      counted >= real,
      `${shape}: counted ${counted} bytes but retained ${real} — a budget that under-counts cannot bound anything`,
    );
  }
});
