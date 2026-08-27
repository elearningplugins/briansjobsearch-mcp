import test from "node:test";
import assert from "node:assert/strict";

import {
  BOARD_CACHE_MAX,
  boardCacheStats,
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
