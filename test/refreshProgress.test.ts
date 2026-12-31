import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  emptyGoHireProgress,
  goHireProgressFrom,
  goHireRetryAfter,
  learnedGoHireAddresses,
  pruneGoHireProgress,
  readdressGoHire,
} from "../src/core/gohire.js";
import {
  MAX_DEFERRALS,
  advanceCrawl,
  boardLiveness,
  cachedCrawlBoards,
  commonCrawlCredit,
  crawlToRead,
} from "../src/core/commonCrawl.js";
import { BlockedError, RateLimitedError, TransientError } from "../src/core/http.js";
import { renderCatalogChange } from "../src/core/catalogReport.js";
import type { BoardRef } from "../src/core/expandBoards.js";
import { urlOf } from "./helpers/urlOf.js";
import { stubEmbraceZoho } from "./helpers/zohoEmbraceStub.js";

// Issue #278: each refresh restarted GoHire at the first bare code and Common Crawl at the newest crawl, so a run re-asked what the last one asked and a release published between runs was skipped.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const DAY = 86_400_000;

/** A clock that moves only when told, so a run's budget can be counted in requests. */
function clock(start: number) {
  let at = start;
  return { now: () => at, set: (to: number) => (at = to), tick: () => (at += 1_000) };
}

/** Answers each GoHire code from a map of statuses; a code mapped to "address" redirects to its full address, and "timeout" throws. Each request moves `onAsk`'s clock. */
function goHire(answers: Record<string, number | "address" | "timeout">, asked: string[], onAsk?: () => void) {
  return (async (url: string) => {
    const code = decodeURIComponent(url.split("/").at(-1)!);
    asked.push(code);
    onAsk?.();
    const answer = answers[code] ?? 404;
    if (answer === "timeout") throw new DOMException("timed out", "TimeoutError");
    if (answer === "address") {
      return new Response(null, {
        status: 301,
        headers: { location: `https://jobs.gohire.io/acme-${code.toLowerCase()}` },
      });
    }
    return new Response("", { status: answer });
  }) as unknown as typeof fetch;
}

const CODES = ["AAAAbbb1", "AAAAbbb2", "AAAAbbb3", "AAAAbbb4", "AAAAbbb5", "AAAAbbb6"];

test("a second GoHire run starts with codes the first never asked, not the same ones again", async () => {
  const progress = emptyGoHireProgress();
  const time = clock(Date.UTC(2026, 11, 1));
  const firstAsked: string[] = [];
  // Two seconds of budget at one second a request lets each run ask about two codes.
  const first = await readdressGoHire(CODES, {
    fetch: goHire({ AAAAbbb1: "address" }, firstAsked, time.tick),
    budgetMs: 2_000,
    now: time.now,
    progress,
  });
  assert.deepEqual(firstAsked, ["AAAAbbb1", "AAAAbbb2"]);
  assert.equal(first.stoppedBy, "budget");
  // Saved and read back, as the workflow's artifact does between runs.
  const saved = goHireProgressFrom(JSON.parse(JSON.stringify(progress)));
  const secondAsked: string[] = [];
  const second = await readdressGoHire(CODES, {
    fetch: goHire({}, secondAsked, time.tick),
    budgetMs: 2_000,
    now: time.now,
    progress: saved,
  });
  assert.deepEqual(secondAsked, ["AAAAbbb3", "AAAAbbb4"]);
  assert.equal(second.unique, 2);
  assert.equal(second.retried, 0);
  assert.equal(second.backlog.unresolved, 5);
});

test("a timeout and a 503 are retried after a week, a 404 after four, and backoff doubles to a cap", async () => {
  const progress = emptyGoHireProgress();
  const start = Date.UTC(2026, 11, 1);
  const time = clock(start);
  const asked: string[] = [];
  const result = await readdressGoHire(["AAAAbbb1", "AAAAbbb2", "AAAAbbb3"], {
    fetch: goHire({ AAAAbbb1: "timeout", AAAAbbb2: 503, AAAAbbb3: 404 }, asked),
    budgetMs: 60_000,
    now: time.now,
    progress,
  });
  assert.deepEqual(result.outcomes, { not_found: 1, no_address: 0, transient: 2 });
  const wait = (code: string) => (Date.parse(progress.codes[code]!.retry_after!) - start) / DAY;
  assert.ok(Math.round(wait("AAAAbbb1")) === 7 && Math.round(wait("AAAAbbb2")) === 7);
  assert.equal(Math.round(wait("AAAAbbb3")), 28);

  // Not due a day later, so nothing is asked; due after a week, so the two temporary failures are asked again.
  time.set(start + DAY);
  const tooSoon: string[] = [];
  await readdressGoHire(["AAAAbbb1", "AAAAbbb2", "AAAAbbb3"], {
    fetch: goHire({}, tooSoon),
    budgetMs: 60_000,
    now: time.now,
    progress,
  });
  assert.deepEqual(tooSoon, []);
  time.set(start + 8 * DAY);
  const due: string[] = [];
  const again = await readdressGoHire(["AAAAbbb1", "AAAAbbb2", "AAAAbbb3"], {
    fetch: goHire({ AAAAbbb1: 503, AAAAbbb2: 503 }, due),
    budgetMs: 60_000,
    now: time.now,
    progress,
  });
  assert.deepEqual(due.sort(), ["AAAAbbb1", "AAAAbbb2"]);
  assert.equal(again.retried, 2);
  assert.equal(progress.codes.AAAAbbb1!.tries, 2);

  const now = Date.UTC(2027, 0, 1);
  assert.equal((Date.parse(goHireRetryAfter("transient", 2, now)) - now) / DAY, 14);
  assert.equal((Date.parse(goHireRetryAfter("transient", 10, now)) - now) / DAY, 56);
  assert.equal((Date.parse(goHireRetryAfter("not_found", 10, now)) - now) / DAY, 168);
});

test("a 429 stops the run and leaves the refused code untried, so it is asked first next time", async () => {
  const progress = emptyGoHireProgress();
  const asked: string[] = [];
  const result = await readdressGoHire(["AAAAbbb1", "AAAAbbb2", "AAAAbbb3"], {
    fetch: goHire({ AAAAbbb1: 404, AAAAbbb2: 429 }, asked),
    budgetMs: 60_000,
    progress,
  });
  assert.equal(result.stoppedBy, "rate-limited");
  assert.deepEqual(asked, ["AAAAbbb1", "AAAAbbb2"]);
  assert.equal(result.asked, 2);
  assert.equal(result.unique, 1);
  assert.equal(progress.codes.AAAAbbb2, undefined);
  const next: string[] = [];
  await readdressGoHire(["AAAAbbb1", "AAAAbbb2", "AAAAbbb3"], { fetch: goHire({}, next), budgetMs: 60_000, progress });
  assert.deepEqual(next, ["AAAAbbb2", "AAAAbbb3"]);
});

test("an address learned in a run whose refresh has not merged is applied again without asking, and dropped once the list holds it", async () => {
  const progress = emptyGoHireProgress();
  await readdressGoHire(["AAAAbbb1"], { fetch: goHire({ AAAAbbb1: "address" }, []), budgetMs: 60_000, progress });
  // The next run checks out main, which still holds the bare code.
  const asked: string[] = [];
  const again = await readdressGoHire(["AAAAbbb1"], { fetch: goHire({}, asked), budgetMs: 60_000, progress });
  assert.deepEqual(asked, []);
  assert.equal(again.backlog.unresolved, 0);
  assert.deepEqual([...learnedGoHireAddresses(["AAAAbbb1"], progress)], [["AAAAbbb1", "acme-aaaabbb1"]]);
  // Once main stores the full address, the code is gone from the list and its entry is cleared.
  assert.equal(pruneGoHireProgress(progress, ["acme-aaaabbb1"]), 1);
  assert.deepEqual(progress.codes, {});
});

test("saved GoHire progress that is malformed starts empty rather than failing the run", () => {
  assert.deepEqual(goHireProgressFrom(null), emptyGoHireProgress());
  assert.deepEqual(goHireProgressFrom({ codes: { AAAAbbb1: { tries: 2 } } }).codes, {});
});

const CRAWLS = ["CC-MAIN-2026-35", "CC-MAIN-2026-39", "CC-MAIN-2026-43", "CC-MAIN-2026-47", "CC-MAIN-2026-51"];

test("a crawl published between runs is read before the newest, but never one older than the first credited", async () => {
  const progressDir = tempDir("bjs-state-");
  const recorded = `Invicto69 dataset; ${commonCrawlCredit("CC-MAIN-2026-39")}`;
  const crawls = async () => CRAWLS;
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded, crawls }), "CC-MAIN-2026-43");
  const more = `${recorded}; ${commonCrawlCredit("CC-MAIN-2026-43")}`;
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded: more, crawls }), "CC-MAIN-2026-47");
  // An explicit starting point reaches further back; a short lookback stops at the newest few.
  assert.equal(
    await crawlToRead({ asked: "latest", progressDir, recorded, crawls, since: "CC-MAIN-2026-35" }),
    "CC-MAIN-2026-35",
  );
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded, crawls, lookback: 1 }), "CC-MAIN-2026-51");
  const all = CRAWLS.map(commonCrawlCredit).join("; ");
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded: all, crawls }), null);
});

test("a crawl named outright is read as asked, whatever is credited or unfinished", async () => {
  const progressDir = tempDir("bjs-state-");
  writeFileSync(
    join(progressDir, "CC-MAIN-2026-43.json"),
    JSON.stringify({ crawl: "CC-MAIN-2026-43", not_answering: [] }),
  );
  const crawls = async () => CRAWLS;
  assert.equal(await crawlToRead({ asked: "CC-MAIN-2026-51", progressDir, recorded: "", crawls }), "CC-MAIN-2026-51");
});

test("an unfinished crawl in the repository's old checkpoint folder is resumed from it until the state has its own", async () => {
  const progressDir = tempDir("bjs-state-");
  const legacyDir = tempDir("bjs-legacy-");
  writeFileSync(
    join(legacyDir, "CC-MAIN-2026-47.json"),
    JSON.stringify({ crawl: "CC-MAIN-2026-47", not_answering: ["lever:gone"] }),
  );
  const crawls = async () => CRAWLS;
  const recorded = commonCrawlCredit("CC-MAIN-2026-51");
  assert.equal(await crawlToRead({ asked: "latest", progressDir, legacyDir, recorded, crawls }), "CC-MAIN-2026-47");
  const checked: string[] = [];
  await advanceCrawl({
    crawl: "CC-MAIN-2026-47",
    found: new Map([
      ["lever:gone", { source: "lever", token: "gone" }],
      ["lever:new", { source: "lever", token: "new" }],
    ]),
    known: new Set(),
    progressDir,
    legacyDir,
    budgetMs: 5_000,
    gapMs: 0,
    check: async (ref) => {
      checked.push(ref.token);
      return { live: false };
    },
  });
  assert.deepEqual(checked, ["new"], "the repository checkpoint's ruled-out board is not asked again");
  assert.equal(
    existsSync(join(legacyDir, "CC-MAIN-2026-47.json")),
    false,
    "a settled crawl's old checkpoint is removed",
  );
});

test("throttling, refusals and failing servers are retried later, never recorded as not answering, and a board that never answers stops holding the crawl open", async () => {
  const progressDir = tempDir("bjs-state-");
  const found = new Map<string, BoardRef>([
    // On a platform of its own, since a 429 leaves the rest of its platform for a later run.
    ["ashby:throttled", { source: "ashby", token: "throttled" }],
    ["lever:refused", { source: "lever", token: "refused" }],
    ["lever:failing", { source: "lever", token: "failing" }],
    ["lever:gone", { source: "lever", token: "gone" }],
  ]);
  const check = async (ref: BoardRef) => {
    if (ref.token === "throttled")
      throw new RateLimitedError("https://api.ashbyhq.com/posting-api/job-board/throttled");
    if (ref.token === "refused") throw new BlockedError("https://api.lever.co/v0/postings/refused", 403);
    if (ref.token === "failing") throw new TransientError("https://api.lever.co/v0/postings/failing", 503);
    return { live: false };
  };
  const runs = [];
  for (let run = 0; run < MAX_DEFERRALS; run++) {
    runs.push(
      await advanceCrawl({
        crawl: "CC-MAIN-2026-43",
        found,
        known: new Set(),
        progressDir,
        budgetMs: 5_000,
        gapMs: 0,
        check,
      }),
    );
  }
  const saved = JSON.parse(readFileSync(join(progressDir, "CC-MAIN-2026-43.json"), "utf8")) as {
    not_answering: string[];
    gave_up: string[];
  };
  assert.deepEqual(saved.not_answering, ["lever:gone"]);
  assert.equal(runs[0]!.deferred, 3);
  assert.equal(runs[0]!.finished, false);
  assert.equal(runs.at(-1)!.gaveUp, 3);
  assert.equal(runs.at(-1)!.finished, true);
  assert.deepEqual(saved.gave_up, ["ashby:throttled", "lever:failing", "lever:refused"]);
});

test("a probe answered 403 is a refusal to retry, not a board that does not exist", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 403,
      ok: false,
      url: urlOf(input),
      body: null,
      json: async () => ({}),
    }) as unknown as Response) as typeof fetch;
  await assert.rejects(boardLiveness({ source: "ashby", token: "acme" }), BlockedError);
});

test("a board read through its reader that times out or is throttled is retried, not counted as not answering", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 429,
      ok: false,
      url: urlOf(input),
      headers: new Headers(),
      body: null,
      text: async () => "",
    }) as unknown as Response) as typeof fetch;
  await assert.rejects(boardLiveness({ source: "trakstar", token: "acme" }), /not read \(throttled\)/);
});

test("a crawl's board list is reused from the cache, rebuilt when the cache is lost or from another extractor, and deduped as the list dedupes", async () => {
  const dir = tempDir("bjs-state-");
  let reads = 0;
  const read = async () => {
    reads++;
    return new Map<string, BoardRef>([
      ["gohire:aaaabbb1", { source: "gohire", token: "AAAAbbb1" }],
      ["gohire:acme-aaaabbb1", { source: "gohire", token: "acme-aaaabbb1" }],
      ["lever:acme", { source: "lever", token: "acme" }],
    ]);
  };
  const first = await cachedCrawlBoards("CC-MAIN-2026-43", dir, read);
  assert.equal(first.fromCache, false);
  assert.equal(first.boards.size, 2, "a GoHire code and its full address are one board");
  const second = await cachedCrawlBoards("CC-MAIN-2026-43", dir, read);
  assert.equal(second.fromCache, true);
  assert.equal(reads, 1);
  // Cache loss: the file is gone, so the index is read again.
  const other = tempDir("bjs-state-");
  assert.equal((await cachedCrawlBoards("CC-MAIN-2026-43", other, read)).fromCache, false);
  // Another extractor's cache is not trusted.
  writeFileSync(
    join(dir, "CC-MAIN-2026-43.boards.json"),
    JSON.stringify({ crawl: "CC-MAIN-2026-43", extractor: -1, boards: [] }),
  );
  assert.equal((await cachedCrawlBoards("CC-MAIN-2026-43", dir, read)).fromCache, false);
  assert.equal(reads, 3);
});

test("a crawl's live boards are added again by a run before the refresh merges, without asking", async () => {
  const progressDir = tempDir("bjs-state-");
  const found = new Map<string, BoardRef>([["lever:acme", { source: "lever", token: "acme" }]]);
  let asked = 0;
  const check = async () => {
    asked++;
    return { live: true, name: "Acme" };
  };
  const first = await advanceCrawl({
    crawl: "CC-MAIN-2026-43",
    found,
    known: new Set(),
    progressDir,
    budgetMs: 5_000,
    gapMs: 0,
    check,
  });
  const second = await advanceCrawl({
    crawl: "CC-MAIN-2026-43",
    found,
    known: new Set(),
    progressDir,
    budgetMs: 5_000,
    gapMs: 0,
    check,
  });
  assert.equal(asked, 1);
  assert.deepEqual(first.rows, second.rows);
  assert.equal(second.finished, true);
});

test("the refresh report states each resumable step's progress", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: [],
    added: [],
    progress: [
      "GoHire: 12 address(es) learned; 40 request(s): 30 first checks, 10 retries; stopped at the time budget.",
    ],
  });
  assert.match(
    report.body,
    /\*\*Progress:\*\* GoHire: 12 address\(es\) learned; 40 request\(s\): 30 first checks, 10 retries/,
  );
});

/** Every request answers with this status and body, or fails at the network when status is 0. */
function answerAll(status: number, body = "") {
  globalThis.fetch = (async () => {
    if (status === 0) throw new TypeError("fetch failed");
    return new Response(body, { status, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
}

for (const source of ["zoho", "teamtailor", "personio"] as const) {
  test(`a ${source} board whose reader is answered 403 is retried, not recorded as not answering`, async () => {
    answerAll(403);
    await assert.rejects(boardLiveness({ source, token: `refused${source}` }));
  });
}

test("a reader whose requests fail at the network is retried, not recorded as not answering", async () => {
  answerAll(0);
  await assert.rejects(boardLiveness({ source: "teamtailor", token: "unreachablenet" }));
});

test("a probe answered with a maintenance page instead of JSON is retried, not recorded as not answering", async () => {
  answerAll(200, "<html><body>We'll be right back</body></html>");
  await assert.rejects(boardLiveness({ source: "ashby", token: "maintenance" }));
});

test("a 404 from a reader or a probe is still a board that is not there", async () => {
  answerAll(404);
  assert.deepEqual(await boardLiveness({ source: "teamtailor", token: "gonetailor" }), {
    live: false,
    name: undefined,
  });
  assert.deepEqual(await boardLiveness({ source: "ashby", token: "goneashby" }), { live: false, name: undefined });
});

test("a board refused on one run and answering on the next is added then, and the crawl is credited only then", async () => {
  const progressDir = tempDir("bjs-crawl-");
  const found = new Map<string, BoardRef>([
    ["zoho:embracesoftwareinc", { source: "zoho", token: "embracesoftwareinc" }],
  ]);
  const run = () =>
    advanceCrawl({ crawl: "CC-MAIN-2026-43", found, known: new Set(), progressDir, budgetMs: 30_000, gapMs: 0 });
  answerAll(403);
  const refused = await run();
  assert.equal(refused.dead, 0, "a refusal is not a board that is gone");
  assert.equal(refused.finished, false, "and the crawl is not credited while it is outstanding");
  stubEmbraceZoho();
  const answered = await run();
  assert.equal(answered.rows.length, 1, "the next run reads it");
  assert.equal(answered.finished, true);
});

test("a cached board list missing its boards, or holding a malformed one, is rebuilt; an empty list is a real answer", async () => {
  const dir = tempDir("bjs-state-");
  const path = join(dir, "CC-MAIN-2026-43.boards.json");
  let reads = 0;
  const read = async () => {
    reads++;
    return new Map<string, BoardRef>([["lever:acme", { source: "lever", token: "acme" }]]);
  };
  await cachedCrawlBoards("CC-MAIN-2026-43", dir, read);
  const { extractor } = JSON.parse(readFileSync(path, "utf8")) as { extractor: number };
  const write = (boards?: unknown) =>
    writeFileSync(
      path,
      JSON.stringify({ crawl: "CC-MAIN-2026-43", extractor, ...(boards === undefined ? {} : { boards }) }),
    );
  for (const broken of [
    undefined,
    "lever:acme",
    [["lever"]],
    [
      ["lever", "acme"],
      ["nowhere", "acme"],
    ],
    [["lever", ""]],
    [{ source: "lever", token: "acme" }],
  ]) {
    write(broken);
    const again = await cachedCrawlBoards("CC-MAIN-2026-43", dir, read);
    assert.equal(again.fromCache, false, `rebuilt from ${JSON.stringify(broken)}`);
    assert.equal(again.boards.size, 1);
  }
  write([]);
  const empty = await cachedCrawlBoards("CC-MAIN-2026-43", dir, read);
  assert.equal(empty.fromCache, true, "an empty list is a crawl that named no boards");
  assert.equal(empty.boards.size, 0);
  assert.equal(reads, 7);
});
