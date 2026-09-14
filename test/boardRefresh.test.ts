import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  REFRESH_TTL_MS,
  BOARD_SOURCE_IDS,
  boardRefreshStatus,
  refreshStaleBoardSources,
  readRefreshState,
  writeRefreshState,
  resetBoardRefresh,
  refreshEnabled,
} from "../src/core/boardRefresh.js";

// The suite runs with BJS_BOARD_REFRESH=off so no other test can fire 169 requests at two public APIs.
delete process.env.BJS_BOARD_REFRESH;

function statePath(): string {
  return join(mkdtempSync(join(tmpdir(), "bjs-refresh-")), "board-refresh.json");
}

const hnResult =
  (boards = 2) =>
  async () => ({
    boards: Array.from({ length: boards }, (_, i) => ({ source: "ashby", token: `t${i}` })),
    warnings: [],
    meta: { queries: 144, succeeded: 144, comments: 1000, candidates: boards, rejected: 0, elapsed_ms: 1 },
  });

const bskyResult =
  (boards = 1) =>
  async () => ({
    boards: Array.from({ length: boards }, (_, i) => ({ source: "lever", token: `b${i}` })),
    warnings: [],
    meta: { feeds: 2, requests: 25, succeeded: 2, posts: 100, candidates: boards, rejected: 0, elapsed_ms: 1 },
  });

test.beforeEach(() => resetBoardRefresh());

test("a source that has never run is stale, and a refresh makes it current", async () => {
  const path = statePath();
  const before = boardRefreshStatus(Date.now(), path);
  assert.deepEqual(before.stale, BOARD_SOURCE_IDS);
  assert.equal(
    before.sources.every((s) => s.last_run_at === null),
    true,
  );

  const result = await refreshStaleBoardSources({
    path,
    hackerNews: hnResult() as never,
    bluesky: bskyResult() as never,
  });
  assert.deepEqual(result.refreshed, BOARD_SOURCE_IDS);
  assert.deepEqual(result.skipped, []);

  const after = boardRefreshStatus(Date.now(), path);
  assert.deepEqual(after.stale, []);
  // The cost has to be observable rather than guessed at: HN is 144 requests, not the "about fifteen" the old comment claimed.
  const hn = after.sources.find((s) => s.source === "hacker-news")!;
  assert.equal(hn.requests, 144);
  assert.equal(hn.boards, 2);
  assert.equal(hn.ok, true);
});

test("a source inside its TTL is skipped, not refreshed again", async () => {
  const path = statePath();
  writeRefreshState(
    { "hacker-news": { last_run_at: Date.now(), ok: true, boards: 5, requests: 144, succeeded: 144, warnings: [] } },
    path,
  );
  let hnRan = false;
  const result = await refreshStaleBoardSources({
    path,
    hackerNews: (async () => {
      hnRan = true;
      return hnResult()();
    }) as never,
    bluesky: bskyResult() as never,
  });
  assert.equal(hnRan, false);
  assert.deepEqual(result.skipped, ["hacker-news"]);
  assert.deepEqual(result.refreshed, ["bluesky"]);
});

test("a record older than the TTL is stale again", () => {
  const path = statePath();
  writeRefreshState(
    {
      "hacker-news": {
        last_run_at: Date.now() - REFRESH_TTL_MS - 1,
        ok: true,
        boards: 5,
        requests: 144,
        succeeded: 144,
        warnings: [],
      },
    },
    path,
  );
  const status = boardRefreshStatus(Date.now(), path);
  assert.ok(status.stale.includes("hacker-news"));
});

// Two searches a second apart must not both fire 144 Algolia queries and 25 feed requests at two public APIs that owe us nothing.
test("concurrent refreshes coalesce into one", async () => {
  const path = statePath();
  let runs = 0;
  const slowHn = (async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 20));
    return hnResult()();
  }) as never;

  const [a, b] = await Promise.all([
    refreshStaleBoardSources({ path, hackerNews: slowHn, bluesky: bskyResult() as never }),
    refreshStaleBoardSources({ path, hackerNews: slowHn, bluesky: bskyResult() as never }),
  ]);
  assert.equal(runs, 1, "one refresh ran; the second caller joined it");
  assert.deepEqual(a.refreshed, b.refreshed);
});

// A source being down must cost the catalog its freshness, not the caller their search — and must not be retried on every single search either.
test("a failing source records the failure and never throws", async () => {
  const path = statePath();
  const result = await refreshStaleBoardSources({
    path,
    hackerNews: (async () => {
      throw new Error("Algolia 503");
    }) as never,
    bluesky: bskyResult() as never,
  });
  assert.deepEqual(result.refreshed, BOARD_SOURCE_IDS);
  const hn = boardRefreshStatus(Date.now(), path).sources.find((s) => s.source === "hacker-news")!;
  assert.equal(hn.ok, false);
  assert.equal(hn.current, true, "a failed attempt still counts as an attempt, so it backs off");
  assert.match(hn.warnings.join(" "), /Algolia 503/);
});

test("a corrupt schedule file is treated as no schedule, not an error", () => {
  const path = statePath();
  writeFileSync(path, "{not json", "utf8");
  assert.deepEqual(readRefreshState(path), {});
  assert.deepEqual(boardRefreshStatus(Date.now(), path).stale, BOARD_SOURCE_IDS);
});

// With persistence off there is nowhere for a discovered board to go, so a refresh would spend 169 requests to learn something it must forget.
test("refreshes are disabled when the learned store is off", async () => {
  const previous = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = "off";
  try {
    assert.equal(refreshEnabled(), false);
    const path = statePath();
    const result = await refreshStaleBoardSources({
      path,
      hackerNews: (async () => {
        throw new Error("must not run");
      }) as never,
      bluesky: (async () => {
        throw new Error("must not run");
      }) as never,
    });
    assert.deepEqual(result.refreshed, []);
    assert.deepEqual(result.skipped, BOARD_SOURCE_IDS);
    assert.equal(existsSync(path), false, "nothing is written when refreshes are off");
  } finally {
    if (previous === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = previous;
  }
});

test("the explicit off switch disables refreshes even with the store on", () => {
  const previous = process.env.BJS_BOARD_REFRESH;
  process.env.BJS_BOARD_REFRESH = "off";
  try {
    assert.equal(refreshEnabled(), false);
    assert.equal(boardRefreshStatus().enabled, false);
  } finally {
    if (previous === undefined) delete process.env.BJS_BOARD_REFRESH;
    else process.env.BJS_BOARD_REFRESH = previous;
  }
});

// The sweep must not call board discovery one of its legs: what it learns reaches the next sweep.
test("a sweep starts a stale refresh in the background and says so", async () => {
  const { createSweepRunner } = await import("../src/core/sweepRunner.js");
  let started = 0;
  const warnings: string[] = [];
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
      boardRefresh: {
        status: () => ({ enabled: true, ttl_ms: REFRESH_TTL_MS, sources: [], stale: ["hacker-news"] }),
        start: () => {
          started++;
        },
      },
    },
  );
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.equal(started, 1);
  assert.match(warnings.join(" "), /enter the next search, not this one/);
});

test("a sweep starts nothing when every board source is current", async () => {
  const { createSweepRunner } = await import("../src/core/sweepRunner.js");
  let started = 0;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
      boardRefresh: {
        status: () => ({ enabled: true, ttl_ms: REFRESH_TTL_MS, sources: [], stale: [] }),
        start: () => {
          started++;
        },
      },
    },
  );
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: () => {} });
  assert.equal(started, 0);
});

// P2 from review: `{"hacker-news":{}}` is valid JSON and an invalid record, and boardRefreshStatus fed its missing last_run_at to new Date(...).toISOString().
test("a structurally invalid record is discarded, not fed to new Date", () => {
  const path = statePath();
  writeFileSync(path, JSON.stringify({ "hacker-news": {}, bluesky: { last_run_at: "yesterday" } }), "utf8");
  assert.deepEqual(readRefreshState(path), {});
  const status = boardRefreshStatus(Date.now(), path);
  assert.deepEqual(status.stale, BOARD_SOURCE_IDS);
  assert.equal(
    status.sources.every((s) => s.last_run_at === null),
    true,
  );
});

test("a record with the wrong field types anywhere is discarded whole", () => {
  const path = statePath();
  writeFileSync(
    path,
    JSON.stringify({
      "hacker-news": { last_run_at: Date.now(), ok: "yes", boards: 1, requests: 1, warnings: [] },
      bluesky: { last_run_at: Date.now(), ok: true, boards: 1, requests: 1, succeeded: 1, warnings: [1, 2] },
    }),
    "utf8",
  );
  assert.deepEqual(readRefreshState(path), {});
});

test("a valid record beside an invalid one survives", () => {
  const path = statePath();
  const good = { last_run_at: Date.now(), ok: true, boards: 3, requests: 144, succeeded: 144, warnings: [] };
  writeFileSync(path, JSON.stringify({ "hacker-news": good, bluesky: null }), "utf8");
  const state = readRefreshState(path);
  assert.deepEqual(state["hacker-news"], good);
  assert.equal(state.bluesky, undefined);
});

// The sweep must not die because a state file on disk is malformed.
test("a sweep survives a refresh schedule that cannot be read", async () => {
  const { createSweepRunner } = await import("../src/core/sweepRunner.js");
  const warnings: string[] = [];
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
      boardRefresh: {
        status: () => {
          throw new Error("EACCES");
        },
        start: () => {},
      },
    },
  );
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.match(warnings.join(" "), /schedule could not be read/);
  assert.match(warnings.join(" "), /search is unaffected/);
});

test("the schedule is written through a temp file, leaving no partial state", () => {
  const path = statePath();
  writeRefreshState(
    { "hacker-news": { last_run_at: 1, ok: true, boards: 0, requests: 0, succeeded: 0, warnings: [] } },
    path,
  );
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(`${path}.${process.pid}.tmp`), false, "the temp file is renamed, not left behind");
});

// P2 from review: both discoverers absorb individual failures into warnings and resolve normally, so a run where every query failed was recorded ok: true and held current for the whole TTL, suppressing any retry.
test("a refresh where every query failed is recorded as a failure", async () => {
  const path = statePath();
  await refreshStaleBoardSources({
    path,
    hackerNews: (async () => ({
      boards: [],
      warnings: ["q1 failed", "q2 failed"],
      meta: { queries: 144, succeeded: 0, comments: 0, candidates: 0, rejected: 0, elapsed_ms: 1 },
    })) as never,
    bluesky: bskyResult() as never,
  });
  const hn = boardRefreshStatus(Date.now(), path).sources.find((s) => s.source === "hacker-news")!;
  assert.equal(hn.ok, false, "nothing answered, so the refresh did not succeed");
  assert.equal(hn.requests, 144, "the attempts still cost 144 requests");
  assert.equal(hn.succeeded, 0, "and none of them answered");
});

test("a partly successful refresh is still a success", async () => {
  const path = statePath();
  await refreshStaleBoardSources({
    path,
    hackerNews: (async () => ({
      boards: [{ source: "ashby", token: "acme" }],
      warnings: ["one query failed"],
      meta: { queries: 144, succeeded: 143, comments: 10, candidates: 1, rejected: 0, elapsed_ms: 1 },
    })) as never,
    bluesky: bskyResult() as never,
  });
  const hn = boardRefreshStatus(Date.now(), path).sources.find((s) => s.source === "hacker-news")!;
  assert.equal(hn.ok, true);
  assert.equal(hn.requests, 144, "cost is what was attempted");
  assert.equal(hn.succeeded, 143, "status is what answered");
});

test("a Bluesky refresh where no feed answered is recorded as a failure", async () => {
  const path = statePath();
  await refreshStaleBoardSources({
    path,
    hackerNews: hnResult() as never,
    bluesky: (async () => ({
      boards: [],
      warnings: ["feed a failed", "feed b failed"],
      meta: { feeds: 2, requests: 0, succeeded: 0, posts: 0, candidates: 0, rejected: 0, elapsed_ms: 1 },
    })) as never,
  });
  const bsky = boardRefreshStatus(Date.now(), path).sources.find((s) => s.source === "bluesky")!;
  assert.equal(bsky.ok, false);
});

// P2 from review: Number("abc") is NaN, which made every source permanently stale — a fresh 169-request refresh after each one finished — and put a non-finite ttl_ms against a numeric output schema.
test("an unparseable TTL falls back to the documented default", async () => {
  const { configuredTtlMs } = await import("../src/core/boardRefresh.js");
  const day = 24 * 60 * 60 * 1000;
  for (const bad of ["abc", "", "0", "-1", "NaN", "Infinity"]) {
    assert.equal(configuredTtlMs(bad), day, `${JSON.stringify(bad)} falls back`);
  }
  assert.equal(configuredTtlMs(undefined), day);
  assert.equal(configuredTtlMs("60000"), 60_000, "a real value is still honoured");
});

test("the published TTL is always a finite number", () => {
  const status = boardRefreshStatus(Date.now(), statePath());
  assert.equal(Number.isFinite(status.ttl_ms), true);
  for (const source of status.sources) assert.equal(Number.isFinite(source.ttl_ms), true);
});
