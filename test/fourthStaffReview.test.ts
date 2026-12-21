import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { resetBoardCache } from "../src/core/boardCache.js";
import { loadCatalog } from "../src/core/catalog.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the fourth staff review of v0.4.12: ADP paging and identity, catalog names and exclusions, one day-only rule, padded sources, and career-page identities. */

const realFetch = globalThis.fetch;
let client: Client;
let server: ReturnType<typeof createServer>;

before(async () => {
  server = createServer();
  client = new Client({ name: "fourth-review", version: "1" });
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
  apply_url: string;
  posted_at: string | null;
  link_status?: string;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

// --- ADP ---

const CID = "340bcf7f-6e2a-408c-8463-00c0e70177ce";
const board = loadCatalog().find((row) => row.token === CID)!;
const ITEM = "9201484318719_2";
const LINK = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&jobId=${ITEM}`;

interface Requisition {
  itemID: string;
  requisitionTitle: string;
  postDate: string;
  requisitionLocations: Array<{ nameCode: { shortName: string } }>;
  requisitionDescription: string;
}

const requisition = (item = ITEM, title = "QA Engineer"): Requisition => ({
  itemID: item,
  requisitionTitle: title,
  postDate: `${hoursAgo(0).slice(0, 10)}T00:02:00`,
  requisitionLocations: [{ nameCode: { shortName: "Orlando, FL, US" } }],
  requisitionDescription: "<p>This role is in Orlando.</p>",
});

/** Serves an ADP board as its API does: 20 rows a page from the 1-based $skip, with the board's total stated on every page. */
function serveAdp(rows: Requisition[] = [requisition()], detail: object = rows[0]!, stated = rows.length): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job-requisitions?")) {
      asked.push(url);
      const skip = Number(new URL(url).searchParams.get("$skip") ?? "1");
      return Response.json({
        jobRequisitions: rows.slice(skip - 1, skip - 1 + 20),
        meta: { startSequence: skip, totalNumber: stated },
      });
    }
    if (url.includes("/job-requisitions/")) return Response.json(detail);
    return new Response('<div id="app"></div><script src="app.js"></script>', {
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
  return asked;
}

const manyRows = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    requisition(
      `92014843${String(i).padStart(5, "0")}_1`,
      i === count - 3 ? "Physical Therapist Assistant" : "Accountant",
    ),
  );

test("an ADP board is read page by page until every posting its API states has arrived", async () => {
  const asked = serveAdp(manyRows(119));
  const result = await expandBoards({
    boards: [{ source: "adp", token: CID }],
    roles: ["Physical Therapist Assistant"],
    widen_roles: false,
    freshness_hours: 720,
    limit: 0,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Physical Therapist Assistant"],
  );
  assert.equal(asked.length, 6);
  assert.match(asked[1]!, /\$skip=21\b/);
  assert.equal(result.meta.boards_partial, undefined, JSON.stringify(result.warnings));
});

test("an ADP board that stops handing over postings is reported as read in part", async () => {
  const rows = manyRows(20);
  serveAdp(rows, rows[0], 119);
  const result = await expandBoards({ boards: [{ source: "adp", token: CID }], freshness_hours: 720, limit: 0 });
  assert.match(JSON.stringify(result.meta.boards_partial), /read 20 of the 119/);
  assert.ok(result.warnings.some((w) => /read only in part/.test(w)));
});

test("a sweep of an ADP board short of its stated total is capped, not complete", async () => {
  const rows = manyRows(20);
  serveAdp(rows, rows[0], 119);
  const run = createSweepRunner({ sources: ["adp"], roles: ["QA Engineer"], exhaustive: true }, { catalog: [board] });
  let state: string | undefined;
  const meta = await run({
    onJob: () => {},
    onProgress: () => {},
    onLeg: (id: string, _label: string, update: { state?: string }) => {
      if (id === "catalog") state = update.state;
    },
  });
  assert.equal(meta.boards_read, 1);
  assert.equal(state, "capped");
});

test("an ADP record for another requisition cannot confirm the one asked about", async () => {
  serveAdp([requisition()], requisition("9201484318722_2", "Accountant"));
  const result = await call<{ jobs: ToolJob[] }>("verify_jobs", {
    urls: [{ url: LINK, title: "QA Engineer" }],
    drop_undated: true,
  });
  assert.deepEqual(
    result.jobs.filter((j) => j.link_status === "confirmed").map((j) => j.title),
    [],
  );
});

test("an ADP web result is confirmed by find_jobs exactly as verify_jobs confirms it", async () => {
  serveAdp();
  const verified = await call<{ jobs: ToolJob[] }>("verify_jobs", { urls: [LINK] });
  assert.equal(verified.jobs[0]?.link_status, "confirmed");
  const found = await findJobs(
    { sources: ["adp"], roles: ["QA Engineer"], expand_boards: false, use_catalog: false },
    {
      provider: {
        name: "offline",
        search: async () => [{ source: "adp", url: LINK, title: "QA Engineer", snippet: "" }],
      },
    },
  );
  assert.equal(found.jobs[0]?.link_status, "confirmed", JSON.stringify(found.warnings));
});

test("a day-only ADP posting meets a one-hour window in expand_boards exactly as in verify_jobs", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T00:15:00Z") });
  serveAdp();
  const verified = await call<{ jobs: ToolJob[] }>("verify_jobs", {
    urls: [LINK],
    freshness_hours: 1,
    drop_undated: true,
  });
  const expanded = await call<{ jobs: ToolJob[]; warnings: string[] }>("expand_boards", {
    boards: [{ source: "adp", token: CID }],
    freshness_hours: 1,
    include_undated: false,
  });
  assert.equal(verified.jobs.length, 0);
  assert.equal(expanded.jobs.length, 0);
  assert.ok(
    expanded.warnings.some((w) => /dated only to the day/.test(w) && /freshness_hours: 24/.test(w)),
    JSON.stringify(expanded.warnings),
  );
});

test("a day-only ADP posting still counts in a window of a day or more", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T00:15:00Z") });
  serveAdp();
  const expanded = await call<{ jobs: ToolJob[] }>("expand_boards", {
    boards: [{ source: "adp", token: CID }],
    freshness_hours: 24,
    include_undated: false,
  });
  assert.equal(expanded.jobs.length, 1);
});

// --- catalog names, exclusions and sources ---

test("catalog_boards then expand_boards keeps the employer the catalog names", async () => {
  serveAdp();
  const { boards, rows } = await call<{ boards: object[]; rows: Array<{ name: string }> }>("catalog_boards", {
    company: board.name,
    sources: ["adp"],
  });
  assert.equal(rows[0]?.name, board.name);
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_boards", { boards, roles: ["QA Engineer"] });
  assert.equal(jobs[0]?.company, board.name);
});

test("a sweep leaves out an employer excluded by the name the catalog gives it", async () => {
  serveAdp();
  const run = createSweepRunner(
    { sources: ["adp"], roles: ["QA Engineer"], exhaustive: true, exclude: [board.name] },
    { catalog: [board] },
  );
  const names: string[] = [];
  const meta = await run({ onJob: (job: { company: string }) => names.push(job.company), onProgress: () => {} });
  assert.equal(meta.boards_read, 1);
  assert.deepEqual(names, []);
});

test("catalog_boards finds a known employer under a padded, capitalised source", async () => {
  const result = await call<{ boards: Array<{ token: string }>; warnings: string[] }>("catalog_boards", {
    company: board.name,
    sources: [" ADP "],
  });
  assert.ok(
    result.boards.some((b) => b.token === CID),
    JSON.stringify(result.warnings),
  );
});

test("plan_search keeps its catalog step for a padded, capitalised source", async () => {
  const plan = await call<{ catalog?: { sources?: string[] } }>("plan_search", {
    roles: ["QA Engineer"],
    sources: [" ADP "],
    full_sweep: false,
  });
  assert.ok(plan.catalog, "the catalog step was dropped");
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
const ld = (nodes: object[]) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
const servePage = (html: string) => {
  globalThis.fetch = (async () => new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;
};
const three = [posting(111111), posting(222222, "Accountant"), posting(333333, "Actuary")];

test("postings sharing their page's address get an id each", async () => {
  servePage(ld(three.map(({ url: _url, ...rest }) => rest)));
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", { urls: [BASE] });
  assert.equal(jobs.length, 3);
  assert.equal(new Set(jobs.map((j) => j.id)).size, 3);
});

test("postings that all state one landing address are not merged before the role filter", async () => {
  servePage(ld(three.map((p) => ({ ...p, url: BASE }))));
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", { urls: [BASE], roles: ["Actuary"] });
  assert.deepEqual(
    jobs.map((j) => j.title),
    ["Actuary"],
  );
});

test("a posting two pages both state fills one slot of a capped answer", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response(
      ld(urlOf(input).endsWith("first") ? [three[0]!] : [three[0]!, posting(222222, "Actuary", 2)]),
    )) as typeof fetch;
  const { jobs } = await call<{ jobs: ToolJob[] }>("expand_career_page", {
    urls: [BASE + "first", BASE + "second"],
    limit: 2,
  });
  assert.deepEqual(
    jobs.map((j) => j.title),
    ["QA Engineer", "Actuary"],
  );
});

test("an ADP board whose later page is rate limited is handed back for a retry", async () => {
  const rows = manyRows(40);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (/\$skip=21/.test(url)) return new Response("", { status: 429, headers: { "retry-after": "0" } });
    return Response.json({ jobRequisitions: rows.slice(0, 20), meta: { startSequence: 1, totalNumber: 40 } });
  }) as typeof fetch;
  const handedBack: string[] = [];
  const result = await expandBoards({
    boards: [{ source: "adp", token: CID }],
    freshness_hours: 720,
    limit: 0,
    onThrottled: (b) => handedBack.push(b.token),
  });
  assert.deepEqual(handedBack, [CID]);
  assert.equal(result.meta.postings_seen, 20);
});
