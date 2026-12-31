import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tempDir } from "./helpers/tempDir.js";
import { join } from "node:path";

import {
  advanceCrawl,
  blocksForPrefix,
  boardLiveness,
  commonCrawlCredit,
  crawlToRead,
  boardsFromCdx,
  commonCrawlBoards,
  fallbackBoardName,
  latestCrawl,
  liveBoards,
  pruneCrawlState,
} from "../src/core/commonCrawl.js";
import { catalogUnchanged } from "../src/core/catalog.js";
import type { EncodedCatalog } from "../src/core/catalog.js";
import { boardFromUrl, workableSearchCompany } from "../src/core/expandBoards.js";
import type { BoardRef } from "../src/core/expandBoards.js";
import { urlOf } from "./helpers/urlOf.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A CDX line as the index stores it: SURT key, timestamp, then a JSON record. */
const cdx = (surt: string, url: string) => `${surt} 20260901000000 {"url": "${url}", "status": "200"}`;

test("the newest crawl is the one collinfo sorts last, whatever order it lists them in", () => {
  const collinfo = [
    { id: "CC-MAIN-2026-34" },
    { id: "CC-MAIN-2026-39" },
    { id: "CC-MAIN-2025-51" },
    { id: "not-a-crawl" },
  ];
  assert.equal(latestCrawl(collinfo), "CC-MAIN-2026-39");
  assert.equal(latestCrawl({ unexpected: true }), null);
});

test("a prefix is read from the block before its first key, which can begin mid-block, through its last", () => {
  const index = [
    "co,lever,api)/x 1\tcdx-00001.gz\t0\t10\t1",
    "co,lever,jobs)/acme 1\tcdx-00001.gz\t10\t20\t2",
    "co,lever,jobs)/zeta 1\tcdx-00001.gz\t30\t40\t3",
    "co,lever,www)/ 1\tcdx-00001.gz\t70\t50\t4",
  ];
  assert.deepEqual(
    blocksForPrefix(index, "co,lever,jobs)").map((b) => b.offset),
    [0, 10, 30],
  );
  // A prefix no block begins with still lives inside the block before where it would sort.
  assert.deepEqual(
    blocksForPrefix(index, "co,lever,eu,jobs)").map((b) => b.offset),
    [0],
  );
});

test("CDX lines become one board each, deduplicated case-insensitively, with crawled files and other hosts left out", () => {
  const text = [
    cdx("co,lever,jobs)/acme/1", "https://jobs.lever.co/acme/1"),
    cdx("co,lever,jobs)/acme/2", "https://jobs.lever.co/Acme/2"),
    cdx("co,lever,jobs)/beta", "https://jobs.lever.co/beta"),
    cdx("com,myworkdayjobs,acme,wd5)/robots.txt", "https://acme.wd5.myworkdayjobs.com/robots.txt"),
    cdx("co,lever,www)/", "https://www.lever.co/"),
    "co,lever,jobs)/broken 20260901000000 {not json",
  ].join("\n");
  const boards = boardsFromCdx(text, "co,lever,jobs)");
  assert.deepEqual([...boards.keys()], ["lever:acme", "lever:beta"]);
  assert.equal(boardsFromCdx(text, "com,myworkdayjobs,").size, 0);
});

test("a stand-in name is read from a slug token, and an opaque token is left unnamed rather than guessed", () => {
  assert.equal(fallbackBoardName("workday", "adient.wd3/external"), "Adient");
  assert.equal(fallbackBoardName("zoho", "access-hr:eu"), "Access HR");
  assert.equal(fallbackBoardName("ultipro", "ABO1001ABODA/eda8a0af-a107-4b3b-9a80-04988433d7fe"), "");
  assert.equal(fallbackBoardName("paylocity", "0005a0af-b8ae-4a24-9ae3-458109fffbda"), "");
});

test("only boards that answer are kept, and a board whose check failed is left for a later run", async () => {
  const boards: BoardRef[] = [
    { source: "lever", token: "live" },
    { source: "lever", token: "gone" },
    { source: "ashby", token: "flaky" },
    { source: "greenhouse", token: "named" },
  ];
  const result = await liveBoards(boards, {
    budgetMs: 5_000,
    gapMs: 0,
    check: async (ref) => {
      if (ref.token === "flaky") throw new Error("socket hang up");
      if (ref.token === "named") return { live: true, name: "Named Inc" };
      return { live: ref.token === "live" };
    },
  });
  assert.deepEqual(result.rows.map((r) => [r.source, r.token, r.name]).sort(), [
    ["greenhouse", "named", "Named Inc"],
    ["lever", "live", "Live"],
  ]);
  assert.deepEqual(result.dead, ["lever:gone"]);
  assert.equal(result.unchecked, 1);
});

test("one platform never has two checks in flight, however many boards it has queued", async () => {
  const inFlight = new Map<string, number>();
  let worst = 0;
  const boards: BoardRef[] = Array.from({ length: 12 }, (_, i) => ({ source: "lever", token: `b${i}` }));
  await liveBoards(boards, {
    budgetMs: 5_000,
    gapMs: 0,
    workers: 6,
    check: async (ref) => {
      const now = (inFlight.get(ref.source) ?? 0) + 1;
      inFlight.set(ref.source, now);
      worst = Math.max(worst, now);
      await new Promise((r) => setTimeout(r, 5));
      inFlight.set(ref.source, now - 1);
      return { live: true };
    },
  });
  assert.equal(worst, 1);
});

test("a board's stated name is used, a name that only restates the token is not, and SmartRecruiters needs postings to count", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io/v1/boards/acme")) return Response.json({ name: "Acme Robotics" });
    if (url.includes("boards-api.greenhouse.io/v1/boards/plain")) return Response.json({ name: "plain" });
    if (url.includes("api.smartrecruiters.com")) return Response.json({ totalFound: 0, content: [] });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  assert.deepEqual(await boardLiveness({ source: "greenhouse", token: "acme" }), { live: true, name: "Acme Robotics" });
  assert.deepEqual(await boardLiveness({ source: "greenhouse", token: "plain" }), { live: true, name: undefined });
  assert.equal((await boardLiveness({ source: "greenhouse", token: "missing" })).live, false);
  assert.equal((await boardLiveness({ source: "smartrecruiters", token: "Anything" })).live, false);
});

test("a crawl is read through cluster.idx and byte ranges of the shards, never the query server", async () => {
  const block = gzipSync(
    Buffer.from(cdx("io,greenhouse,job-boards)/acme/jobs/1", "https://job-boards.greenhouse.io/acme/jobs/1")),
  );
  const requested: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    requested.push(url);
    if (url.endsWith("/cluster.idx")) {
      return new Response(`io,greenhouse,job-boards)/acme 1\tcdx-00042.gz\t0\t${block.length}\t1\n`);
    }
    assert.equal(new Headers(init?.headers).get("range"), `bytes=0-${block.length - 1}`);
    return new Response(block, { status: 206 });
  }) as typeof fetch;
  const boards = await commonCrawlBoards("CC-MAIN-2026-39", { fetchImpl, gapMs: 0 });
  assert.deepEqual([...boards.values()], [{ source: "greenhouse", token: "acme" }]);
  assert.ok(requested.every((u) => u.startsWith("https://data.commoncrawl.org/cc-index/collections/CC-MAIN-2026-39/")));
});

test("a malformed percent escape in one indexed URL is skipped, not thrown out of the whole crawl", () => {
  assert.equal(boardFromUrl("https://jobs.lever.co/%"), null);
  assert.equal(boardFromUrl("https://job-boards.greenhouse.io/%zz/jobs/1"), null);
  assert.equal(workableSearchCompany("https://jobs.workable.com/view/1/qa-in-x-at-%E0%A4%A"), null);
  const text = [
    cdx("co,lever,jobs)/%", "https://jobs.lever.co/%"),
    cdx("co,lever,jobs)/acme", "https://jobs.lever.co/acme"),
  ].join("\n");
  assert.deepEqual([...boardsFromCdx(text, "co,lever,jobs)").keys()], ["lever:acme"]);
});

test("a board that is not there has its response body cancelled, not left holding a socket", async () => {
  let cancelled = 0;
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("not found"));
        },
        cancel() {
          cancelled++;
        },
      }),
      { status: 404 },
    )) as typeof fetch;
  assert.equal((await boardLiveness({ source: "ashby", token: "missing" })).live, false);
  assert.equal(cancelled, 1);
});

test("an export that only credits a finished crawl still writes, so the crawl is not read again next week", () => {
  const encoded = (source_dataset: string): EncodedCatalog => ({
    version: "v1",
    source_dataset,
    fields: ["source", "token"],
    rows: [["lever", "acme"]],
  });
  const before = encoded("Invicto69 dataset");
  const credit = "Common Crawl CC-MAIN-2026-43 URL index";
  assert.equal(catalogUnchanged(before, encoded(`Invicto69 dataset; ${credit}`), [credit]), false);
  assert.equal(
    catalogUnchanged(encoded(`Invicto69 dataset; ${credit}`), encoded(`Invicto69 dataset; ${credit}`), [credit]),
    true,
  );
  // A registry that changed no row is still not credited on its own, as before.
  assert.equal(catalogUnchanged(before, encoded("Invicto69 dataset; some registry"), []), true);
  assert.equal(catalogUnchanged(null, before, []), false);
});

test("a crawl too big for one run resumes past the boards earlier runs found not answering, and is finished once all are checked", async () => {
  const progressDir = tempDir("bjs-cc-progress-");
  const found = new Map<string, BoardRef>(
    Array.from({ length: 20 }, (_, i): [string, BoardRef] => [`lever:b${i}`, { source: "lever", token: `b${i}` }]),
  );
  const checkedPerRun: string[][] = [];
  const known = new Set<string>();
  let finished = false;
  let live: string[] = [];
  for (let run = 0; run < 10 && !finished; run++) {
    const checked: string[] = [];
    const result = await advanceCrawl({
      crawl: "CC-MAIN-2026-43",
      found,
      known,
      progressDir,
      budgetMs: 5_000,
      gapMs: 0,
      maxChecks: 3,
      check: async (ref) => {
        checked.push(ref.token);
        return { live: ref.token === "b19" };
      },
    });
    checkedPerRun.push(checked);
    // A live board enters the catalog, which is what the next run's known set is built from.
    for (const row of result.rows) known.add(`${row.source}:${row.token}`.toLowerCase());
    live = [...live, ...result.rows.map((r) => r.token)];
    finished = result.finished;
  }
  const all = checkedPerRun.flat();
  assert.equal(new Set(all).size, all.length, "no board is checked twice across runs");
  assert.equal(all.length, 20);
  assert.deepEqual(live, ["b19"]);
  assert.ok(finished, "the crawl finishes and can be credited");
  // A finished crawl keeps its record, marked finished, until the list credits it, so a run before the refresh merges can add its boards again without asking.
  const saved = JSON.parse(readFileSync(join(progressDir, "CC-MAIN-2026-43.json"), "utf8")) as { finished: boolean };
  assert.equal(saved.finished, true);
  assert.deepEqual(pruneCrawlState(progressDir, commonCrawlCredit("CC-MAIN-2026-43")), ["CC-MAIN-2026-43.json"]);
  assert.equal(existsSync(join(progressDir, "CC-MAIN-2026-43.json")), false);
});

test("progress kept for one crawl is never read as another's", async () => {
  const progressDir = tempDir("bjs-cc-progress-");
  const found = new Map<string, BoardRef>([
    ["lever:a", { source: "lever", token: "a" }],
    ["lever:b", { source: "lever", token: "b" }],
  ]);
  const dead = async () => ({ live: false });
  await advanceCrawl({
    crawl: "CC-MAIN-2026-43",
    found,
    known: new Set(),
    progressDir,
    budgetMs: 5_000,
    maxChecks: 1,
    check: dead,
  });
  const saved = JSON.parse(readFileSync(join(progressDir, "CC-MAIN-2026-43.json"), "utf8")) as {
    not_answering: string[];
  };
  assert.equal(saved.not_answering.length, 1);
  const other = await advanceCrawl({
    crawl: "CC-MAIN-2026-47",
    found,
    known: new Set(),
    progressDir,
    budgetMs: 5_000,
    check: dead,
  });
  assert.equal(other.candidates, 2);
});

test("an unfinished crawl is resumed before a newer one collinfo lists, so its checkpoint is never stranded", async () => {
  const progressDir = tempDir("bjs-cc-progress-");
  const checkpoint = join(progressDir, "CC-MAIN-2026-43.json");
  writeFileSync(checkpoint, JSON.stringify({ crawl: "CC-MAIN-2026-43", not_answering: ["lever:gone"] }));
  let askedCollinfo = 0;
  const crawls = async () => {
    askedCollinfo++;
    return ["CC-MAIN-2026-43", "CC-MAIN-2026-47"];
  };
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded: "", crawls }), "CC-MAIN-2026-43");
  assert.equal(askedCollinfo, 0, "a waiting checkpoint does not depend on the collinfo host at all");
  // Once finished, the crawl is credited and its checkpoint deleted, and the newer crawl is next.
  rmSync(checkpoint);
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded: "", crawls }), "CC-MAIN-2026-47");
});

test("a checkpoint for a crawl already credited does not hold back newer crawls, and a named crawl is read as asked", async () => {
  const progressDir = tempDir("bjs-cc-progress-");
  writeFileSync(join(progressDir, "CC-MAIN-2026-39.json"), "{}");
  writeFileSync(join(progressDir, "notes.json"), "{}");
  const recorded = `Invicto69 dataset; ${commonCrawlCredit("CC-MAIN-2026-39")}`;
  const crawls = async () => ["CC-MAIN-2026-39", "CC-MAIN-2026-47"];
  assert.equal(await crawlToRead({ asked: "latest", progressDir, recorded, crawls }), "CC-MAIN-2026-47");
  assert.equal(await crawlToRead({ asked: "CC-MAIN-2024-51", progressDir, recorded, crawls }), "CC-MAIN-2024-51");
  assert.equal(
    await crawlToRead({ asked: "latest", progressDir: join(progressDir, "missing"), recorded, crawls }),
    "CC-MAIN-2026-47",
  );
});
