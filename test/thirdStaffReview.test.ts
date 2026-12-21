import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { resetBoardCache } from "../src/core/boardCache.js";
import { findJobs } from "../src/core/findJobs.js";
import { placeInWindow } from "../src/core/freshness.js";
import { checkLiveness } from "../src/core/liveness.js";
import { resultLimit } from "../src/core/resultLimit.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { countInWindow } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the third staff review of 0.4.11: career-page grouping, result limits, hidden closure text, Workday coverage, Wellfound titles, day-only windows and skipped searches. */

const realFetch = globalThis.fetch;
const previousAdvanced = process.env.BJS_ADVANCED_TOOLS;
let client: Client;
let server: ReturnType<typeof createServer>;

before(async () => {
  process.env.BJS_ADVANCED_TOOLS = "1";
  server = createServer();
  client = new Client({ name: "third-review", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
});
after(async () => {
  await Promise.all([server.close(), client.close()]);
  if (previousAdvanced === undefined) delete process.env.BJS_ADVANCED_TOOLS;
  else process.env.BJS_ADVANCED_TOOLS = previousAdvanced;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
  resetRateLimits();
});

interface ToolJob {
  title: string;
  apply_url: string;
  alternate_urls?: string[];
}

async function call<T = { jobs: ToolJob[] }>(name: string, args: object): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  assert.ok(!response.isError, JSON.stringify(response.content).slice(0, 300));
  return response.structuredContent as T;
}

const base = "https://example.org/jobs/";
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const job = (id: number, title = "QA Engineer", age = 1) => ({
  "@type": "JobPosting",
  title,
  url: base + id,
  hiringOrganization: { name: "Acme" },
  datePosted: ago(age),
});
const ld = (nodes: unknown) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
const serve = (html: string | ((url: string) => string)) => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response(typeof html === "string" ? html : html(urlOf(input)), {
      headers: { "Content-Type": "text/html" },
    })) as typeof fetch;
};
const three = [job(111111), job(222222, "Accountant"), job(333333, "Actuary")];
const expand = (opts: object = {}) => call("expand_career_page", { urls: [base], ...opts });

// --- career pages: each requisition passes the filters before any grouping ---

test("an old requisition does not hide a fresh one that shares its label", async () => {
  serve(ld([job(111111, "QA Engineer", 72), job(222222)]));
  const { jobs } = await expand({ freshness_hours: 24 });
  assert.deepEqual(
    jobs.map((j) => j.apply_url),
    [base + "222222"],
  );
});

test("a fresh career-page posting carries no alternate from outside the window", async () => {
  serve(ld([job(222222), job(111111, "QA Engineer", 72)]));
  const { jobs } = await expand({ freshness_hours: 24 });
  assert.deepEqual(
    jobs.flatMap((j) => [j.apply_url, ...(j.alternate_urls ?? [])]),
    [base + "222222"],
  );
});

test("postings without their own links stay separate jobs", async () => {
  serve(ld(three.map(({ url: _url, ...rest }) => rest)));
  const { jobs } = await expand();
  assert.deepEqual(jobs.map((j) => j.title).sort(), ["Accountant", "Actuary", "QA Engineer"]);
  const { jobs: actuaries } = await expand({ roles: ["Actuary"] });
  assert.deepEqual(
    actuaries.map((j) => j.title),
    ["Actuary"],
  );
});

test("a posting the employer marked as expired is left out, and the reply says so", async () => {
  serve(ld({ ...three[0], datePosted: ago(12), validThrough: ago(2) }));
  const result = await call<{ jobs: ToolJob[]; warnings: string[] }>("expand_career_page", { urls: [base] });
  assert.equal(result.jobs.length, 0);
  assert.ok(result.warnings.some((w) => /expired/.test(w)));
});

test("a posting whose end date is still ahead is kept", async () => {
  serve(ld({ ...three[0], validThrough: new Date(Date.now() + 86_400_000).toISOString() }));
  assert.equal((await expand()).jobs.length, 1);
});

// --- limits: 0 means no limit, and the limit is the whole reply's ---

test("resultLimit treats 0 as no limit and keeps the default when omitted", () => {
  assert.equal(resultLimit(0, 50), Number.POSITIVE_INFINITY);
  assert.equal(resultLimit(undefined, 50), 50);
  assert.equal(resultLimit(3, 50), 3);
});

test("expand_career_page with limit 0 returns every eligible posting", async () => {
  serve(ld(three));
  assert.equal((await expand({ limit: 0 })).jobs.length, 3);
});

test("a positive career-page limit caps the whole reply across pages, newest first", async () => {
  serve((url) => ld(url.includes("second") ? job(222222, "Accountant", 1) : job(111111, "QA Engineer", 5)));
  const result = await call<{ jobs: ToolJob[]; warnings: string[] }>("expand_career_page", {
    urls: [base + "first", base + "second"],
    limit: 1,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Accountant"],
  );
  assert.ok(result.warnings.some((w) => /newest 1 of 2/.test(w)));
});

test("discover_wellfound with limit 0 returns every match it saw", async () => {
  serve("/jobs/111111-actuary /jobs/222222-actuary /jobs/333333-actuary");
  const result = await call<{ urls: string[] }>("discover_wellfound", { roles: ["Actuary"], limit: 0 });
  assert.equal(result.urls.length, 3);
});

// --- closure notices come only from what a visitor sees ---

const live = `<h1>QA Engineer</h1><button>Apply now</button>${ld(three[0])}`;
const hiddenNotice = '<script>window.messages={"missing":"Job not found"}</script>';

for (const [name, html] of [
  ["a script's unused message", live + hiddenNotice],
  ["a script's message after 8,000 characters", live + "a".repeat(8500) + hiddenNotice],
  ["a template's message", `${live}<template><p>Job not found</p></template>`],
  ["a comment's message", `${live}<!-- This job has expired -->`],
] as const) {
  test(`${name} does not close a live posting`, async () => {
    serve(html);
    const result = await call<{ jobs: ToolJob[]; rejected: unknown[] }>("verify_jobs", { urls: [three[0].url] });
    assert.equal(result.jobs.length, 1, JSON.stringify(result.rejected));
    assert.equal((await checkLiveness(three[0].url, "QA Engineer")).live, true);
  });
}

test("a closure notice a visitor can see still closes the posting", async () => {
  serve(`<h1>QA Engineer</h1><p>This job is no longer available.</p>${ld(three[0])}`);
  const { jobs, rejected } = await verifyJobs({ urls: [three[0].url] });
  assert.equal(jobs.length, 0);
  assert.equal(rejected.length, 1);
  assert.equal((await checkLiveness(three[0].url, "QA Engineer")).live, false);
});

// --- one window rule for every tool and the report ---

test("a day-only date agrees with the report about the past hour", async (t) => {
  const now = Date.parse("2026-12-20T00:15:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  serve(ld({ ...three[0], datePosted: "2026-12-20" }));
  const result = await verifyJobs({ urls: [three[0].url], freshness_hours: 1, drop_undated: true });
  assert.equal(result.jobs.length, countInWindow(result.jobs, "1", now));
  assert.equal(result.jobs.length, 0);
  assert.match(result.rejected[0]!.reason, /dated only to the day/);
});

test("the shared window rule matches the report for day-only and timed dates", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(placeInWindow("2026-12-20", 1, now), "outside");
  assert.equal(placeInWindow("2026-12-20", 24, now), "inside");
  assert.equal(placeInWindow("2026-12-18", 24, now), "outside");
  assert.equal(placeInWindow("2026-12-20T11:30:00Z", 1, now), "inside");
  assert.equal(placeInWindow("2026-12-20T14:00:00Z", 24, now), "future");
  assert.equal(placeInWindow(null, 24, now), "undated");
});

// --- metadata and Wellfound titles ---

test("an empty answer that ran out of time still counts the searches it did not run", async () => {
  const result = await findJobs(
    { roles: ["Actuary", "Accountant", "Chef"], sources: ["greenhouse"], use_catalog: false, search_budget_ms: 40 },
    { provider: { name: "fake", concurrency: 1, minIntervalMs: 1000, search: async () => [] } },
  );
  assert.equal(result.jobs.length, 0);
  assert.ok((result.meta.counts.searches_not_run ?? 0) > 0, JSON.stringify(result.meta.counts));
});

test("Wellfound postings follow the same title rule as every other source", async () => {
  const url = "https://wellfound.com/jobs/111111-product-marketing-manager";
  serve((target) => (target.includes("/role/") ? url : ld({ ...job(111111, "Product Marketing Manager"), url })));
  const result = await findJobs(
    { roles: ["Product Manager"], sources: ["wellfound"], use_catalog: false },
    { provider: { name: "fake", search: async () => [] } },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    [],
  );
});

// --- a Workday read that skipped candidates is not complete ---

test("a Workday sweep that skipped matching candidates is capped and names the board as partial", async () => {
  const board = {
    source: "workday" as const,
    token: "thirdreview.wd5/Careers",
    name: "Third Review",
    industry: "software",
    country: "united states",
  };
  const rows = Array.from({ length: 60 }, (_, i) => ({
    title: "QA Engineer",
    externalPath: `/job/Chicago/Engineer_JR${700000 + i}`,
    locationsText: "Chicago",
    postedOn: "Posted Today",
  }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (url.includes("/job/")) {
      return Response.json({ jobPostingInfo: { remoteType: url.endsWith("700059") ? "Remote" : "Onsite" } });
    }
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    return Response.json({ total: 60, jobPostings: rows.slice(offset, offset + 20) });
  }) as typeof fetch;
  const run = createSweepRunner(
    { sources: ["workday"], roles: ["QA Engineer"], remote: true, exhaustive: true },
    { catalog: [board] },
  );
  let state: string | undefined;
  let detail: string | undefined;
  const jobs: string[] = [];
  const meta = await run({
    onJob: (j) => jobs.push(j.apply_url),
    onProgress: () => {},
    onWarning: () => {},
    onLeg: (id, _label, update) => {
      if (id === "catalog") ({ state, detail } = update as { state?: string; detail?: string });
    },
  });
  assert.equal(meta.boards_read, 1);
  assert.ok(jobs.some((u) => u.endsWith("700059")) || state === "capped", JSON.stringify({ state, detail, jobs }));
  assert.match(detail ?? "", /read only in part/);
  assert.equal(meta.boards_partial, 1);
});
