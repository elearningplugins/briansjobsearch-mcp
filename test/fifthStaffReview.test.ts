import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { resetBoardCache } from "../src/core/boardCache.js";
import { loadCatalog } from "../src/core/catalog.js";
import { type BoardSource, expandBoards } from "../src/core/expandBoards.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the fifth staff review of v0.4.13: one coverage contract for every paged board reader, catalog names however a board is passed, and career-page duplicates. */

const realFetch = globalThis.fetch;
let client: Client;
let server: ReturnType<typeof createServer>;

before(async () => {
  server = createServer();
  client = new Client({ name: "fifth-review", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  await client.listTools();
});
after(async () => {
  await Promise.all([server.close(), client.close()]);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
  resetRateLimits();
});

async function call<T>(name: string, args: object): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  assert.ok(!response.isError, JSON.stringify(response.content).slice(0, 300));
  return response.structuredContent as T;
}

interface ToolJob {
  id: string;
  title: string;
  company: string;
  posted_at: string | null;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const today = hoursAgo(0).slice(0, 10);

// --- one coverage contract for every paged board reader ---

/** The catalog ADP board these tests read, by its public cid. */
const CID = "340bcf7f-6e2a-408c-8463-00c0e70177ce";

/** How a paged platform lists its board: its page size, how a request names the page, and how a page carries rows and the total. */
interface PagedPlatform {
  source: BoardSource;
  token: string;
  pageSize: number;
  isList: (url: string) => boolean;
  offsetOf: (url: string) => number;
  page: (rows: Array<{ id: string; title: string }>, total: number) => unknown;
}

const PLATFORMS: PagedPlatform[] = [
  {
    source: "adp",
    token: CID,
    pageSize: 20,
    isList: (url) => url.includes("/job-requisitions?"),
    offsetOf: (url) => Number(new URL(url).searchParams.get("$skip") ?? "1") - 1,
    page: (rows, total) => ({
      jobRequisitions: rows.map((r) => ({ itemID: r.id, requisitionTitle: r.title, postDate: `${today}T00:02:00` })),
      meta: { totalNumber: total },
    }),
  },
  {
    source: "smartrecruiters",
    token: "Acme",
    pageSize: 100,
    isList: (url) => url.includes("/postings?"),
    offsetOf: (url) => Number(new URL(url).searchParams.get("offset") ?? "0"),
    page: (rows, total) => ({
      content: rows.map((r) => ({ id: r.id, name: r.title, releasedDate: hoursAgo(1) })),
      totalFound: total,
    }),
  },
  {
    source: "oracle",
    token: "demo.fa.us2.oraclecloud.com:CX_1",
    pageSize: 200,
    isList: (url) => url.includes("recruitingCEJobRequisitions?"),
    offsetOf: (url) => Number(/,offset=(\d+)/.exec(url)?.[1] ?? "0"),
    page: (rows, total) => ({
      items: [
        { TotalJobsCount: total, requisitionList: rows.map((r) => ({ Id: r.id, Title: r.title, PostedDate: today })) },
      ],
    }),
  },
];

/** A board of `count` postings whose last one is the only Actuary, so a reader that stops early cannot find it. */
const boardOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: String(7440001678 + i),
    title: i === count - 1 ? "Actuary" : `Accountant ${i}`,
  }));

/** Serves a paged board, answering a later page with `later` when given; other requests (employer names) get an empty answer. */
function servePaged(platform: PagedPlatform, rows: ReturnType<typeof boardOf>, later?: () => Response): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (!platform.isList(url)) return Response.json({ items: [] });
    asked.push(url);
    const offset = platform.offsetOf(url);
    if (offset > 0 && later) return later();
    return Response.json(platform.page(rows.slice(offset, offset + platform.pageSize), rows.length));
  }) as typeof fetch;
  return asked;
}

const read = (platform: PagedPlatform, extra: object = {}) =>
  expandBoards({
    boards: [{ source: platform.source, token: platform.token }],
    roles: ["Actuary"],
    widen_roles: false,
    limit: 0,
    defer_salary: true,
    freshness_hours: 720,
    ...extra,
  });

for (const platform of PLATFORMS) {
  test(`${platform.source} reads every page up to the total it states`, async () => {
    const rows = boardOf(platform.pageSize * 2 + 1);
    const asked = servePaged(platform, rows);
    const result = await read(platform);
    assert.deepEqual(
      result.jobs.map((j) => j.title),
      ["Actuary"],
    );
    assert.equal(asked.length, 3);
    assert.equal(result.meta.postings_seen, rows.length);
    assert.equal(result.meta.boards_partial, undefined, JSON.stringify(result.warnings));
  });

  test(`${platform.source} reports a board that stops short of its stated total as read in part`, async () => {
    const rows = boardOf(platform.pageSize + 1);
    servePaged(platform, rows, () => Response.json(platform.page([], rows.length)));
    const result = await read(platform);
    assert.equal(result.meta.boards_partial?.length, 1);
    assert.match(
      JSON.stringify(result.meta.boards_partial),
      new RegExp(`read ${platform.pageSize} of the ${rows.length}`),
    );
  });

  for (const [kind, answer] of [
    ["malformed JSON", () => new Response('{"partial":[')],
    [
      "a body that breaks off",
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError("terminated"));
            },
          }),
        ),
    ],
    ["HTTP 503", () => new Response("outage", { status: 503 })],
  ] as const) {
    test(`${platform.source} keeps the pages it read and says so when a later page is ${kind}`, async () => {
      const rows = boardOf(platform.pageSize + 1);
      servePaged(platform, rows, answer);
      const result = await read(platform, { roles: [] });
      assert.equal(result.meta.postings_seen, platform.pageSize);
      assert.equal(result.meta.boards_partial?.length, 1);
    });
  }

  test(`${platform.source} hands a board back for a retry when a later page is rate limited`, async () => {
    const rows = boardOf(platform.pageSize + 1);
    servePaged(platform, rows, () => new Response("", { status: 429, headers: { "retry-after": "0" } }));
    const handedBack: string[] = [];
    const result = await read(platform, { onThrottled: (b: { token: string }) => handedBack.push(b.token) });
    assert.deepEqual(handedBack, [platform.token]);
    assert.equal(result.meta.postings_seen, platform.pageSize);
  });
}

// --- catalog names however a board is passed ---

const board = loadCatalog().find((row) => row.token === CID)!;
const LINK = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&jobId=9201484318719_2`;

function serveAdp(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job-requisitions?")) {
      return Response.json({
        jobRequisitions: [
          { itemID: "9201484318719_2", requisitionTitle: "QA Engineer", postDate: `${today}T00:02:00` },
        ],
        meta: { totalNumber: 1 },
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

test("a posting URL for a catalog board does not erase the board's employer", async () => {
  serveAdp();
  const { boards } = await call<{ boards: object[] }>("catalog_boards", { company: board.name, sources: ["adp"] });
  const result = await call<{ jobs: ToolJob[] }>("expand_boards", { boards, urls: [LINK], roles: ["QA Engineer"] });
  assert.equal(result.jobs[0]?.company, board.name);
});

test("a board reached only by its posting URL takes the catalog's employer, and exclusions match it", async () => {
  serveAdp();
  const named = await call<{ jobs: ToolJob[] }>("expand_boards", { urls: [LINK], roles: ["QA Engineer"] });
  assert.equal(named.jobs[0]?.company, board.name);
  resetBoardCache();
  const excluded = await call<{ jobs: ToolJob[] }>("expand_boards", {
    urls: [LINK],
    roles: ["QA Engineer"],
    exclude: [board.name],
  });
  assert.deepEqual(excluded.jobs, []);
});

// --- career pages ---

const BASE = "https://example.org/jobs/";
const posting = (i: number, title = "QA Engineer", age = 1) => ({
  "@type": "JobPosting",
  title,
  url: BASE + i,
  hiringOrganization: { name: "Acme" },
  datePosted: hoursAgo(age),
});
const ld = (nodes: object | object[]) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
const servePages = (byEnding: Record<string, string>) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const ending = Object.keys(byEnding).find((end) => url.endsWith(end)) ?? "";
    return new Response(byEnding[ending] ?? "", { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
};

test("one posting stated under a shared link on one page and its own link on another fills one slot", async () => {
  const qa = posting(111111);
  servePages({
    first: ld([qa, { ...qa, title: "Data Engineer", datePosted: hoursAgo(4) }]),
    second: ld([qa, posting(333333, "Actuary", 2)]),
  });
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", {
    urls: [BASE + "first", BASE + "second"],
    limit: 2,
  });
  assert.deepEqual(
    jobs.map((j) => j.title),
    ["QA Engineer", "Actuary"],
  );
});

test("an expired copy of a posting does not hide its live copy", async () => {
  const qa = posting(111111, "QA Engineer", 4);
  servePages({
    "": ld([
      { ...qa, validThrough: hoursAgo(2) },
      { ...qa, validThrough: hoursAgo(-48) },
    ]),
  });
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", { urls: [BASE] });
  assert.equal(jobs.length, 1);
});

test("the dated copy of a posting two pages state is kept, whichever page comes first", async () => {
  const qa = posting(111111);
  servePages({ first: ld({ ...qa, datePosted: undefined }), second: ld(qa) });
  for (const urls of [
    [BASE + "first", BASE + "second"],
    [BASE + "second", BASE + "first"],
  ]) {
    const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", { urls });
    assert.deepEqual(
      jobs.map((j) => j.posted_at),
      [qa.datePosted],
    );
  }
});

// --- what counts as the end of a paged board ---

test("a board whose stated total counts one posting twice is read in full, not in part", async () => {
  const oracle = PLATFORMS.find((p) => p.source === "oracle")!;
  const rows = boardOf(30);
  // Oracle counts 31 rows: the first page sends 30, and the 31st row repeats one already sent.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (!oracle.isList(url)) return Response.json({ items: [] });
    return Response.json(oracle.page(oracle.offsetOf(url) ? rows.slice(-1) : rows, 31));
  }) as typeof fetch;
  const result = await read(oracle, { roles: [] });
  assert.equal(result.meta.postings_seen, 30);
  assert.equal(result.meta.boards_partial, undefined, JSON.stringify(result.warnings));
});

test("a platform that ignores the offset and resends its first page is read in part", async () => {
  const adp = PLATFORMS.find((p) => p.source === "adp")!;
  const rows = boardOf(21);
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    adp.isList(urlOf(input)) ? Response.json(adp.page(rows.slice(0, 20), 21)) : Response.json({})) as typeof fetch;
  const result = await read(adp, { roles: [] });
  assert.equal(result.meta.boards_partial?.length, 1);
});
