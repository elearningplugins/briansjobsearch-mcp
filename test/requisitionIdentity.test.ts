import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { findJobs } from "../src/core/findJobs.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { reconcileWithSweep } from "../src/core/sweepReconcile.js";
import { postingIdOf } from "../src/core/normalize.js";
import { sameRequisition } from "../src/core/dedupe.js";
import { sourceForUrl } from "../src/core/sources.js";
import { JobStream } from "../src/core/jobStream.js";
import { renderReport } from "../src/report/html.js";
import { createServer } from "../src/mcp/server.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { tempDir } from "./helpers/tempDir.js";
import { startSweep, getSweep, resetSweeps } from "../src/core/sweepJobs.js";
import { urlOf } from "./helpers/urlOf.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review 0.4.7 findings 1, 2, 4 and 7: each requisition keeps its own identity until it has passed its own checks. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();
const STALE = new Date(Date.now() - 90 * 3_600_000).toISOString();

const gh = (token: string, id: number) => `https://job-boards.greenhouse.io/${token}/jobs/${id}`;

const job = (url: string, extra: Partial<Job> = {}): Job => ({
  id: url,
  company: "Acme",
  title: "QA Engineer",
  source: "greenhouse",
  location: "Austin",
  remote: false,
  apply_url: url,
  posted_at: NOW,
  freshness_confidence: "high",
  salary: null,
  snippet: "QA",
  ...extra,
});

/** A Greenhouse board listing two same-labelled requisitions, and posting pages where `dead` answers 404. */
function twoRequisitionBoard(token: string, dead: number, checks: string[] = []) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io")) {
      if (/\/jobs\/\d+/.test(url)) return Response.json({ content: "QA" });
      return Response.json({
        jobs: [111, 222].map((id) => ({
          id,
          title: "QA Engineer",
          company_name: "Acme",
          absolute_url: gh(token, id),
          location: { name: "Austin" },
          first_published: NOW,
        })),
      });
    }
    checks.push(url);
    return new Response("<h1>QA Engineer</h1>Apply", { status: url.endsWith(`/${dead}`) ? 404 : 200 });
  }) as typeof fetch;
}

const catalog = (token: string): CatalogRow[] => [
  { source: "greenhouse", token, name: "Acme", country: "", industry: "" },
];
const noSearch = { name: "fixture", search: async () => [] };

// Finding 1: board and vendor readers hand internal consumers every requisition.

for (const dead of [111, 222]) {
  test(`find_jobs checks both same-labelled requisitions from a catalog board when ${dead} is dead`, async () => {
    const token = `ident-board-${dead}`;
    const checks: string[] = [];
    twoRequisitionBoard(token, dead, checks);
    const result = await findJobs(
      { roles: ["QA Engineer"], sources: ["greenhouse"], freshness_hours: 24 },
      {
        provider: noSearch,
        sweep: (input) => catalogSweep({ ...input, max_age_ms: 0 }, catalog(token)),
      },
    );
    const live = dead === 111 ? 222 : 111;
    assert.deepEqual(checks.sort(), [gh(token, 111), gh(token, 222)], "each requisition is checked on its own");
    assert.deepEqual(
      result.jobs.map((j) => j.apply_url),
      [gh(token, live)],
    );
    assert.equal(result.jobs[0]!.link_status, "confirmed");
    assert.deepEqual(result.jobs[0]!.alternate_urls ?? [], [], "the dead requisition is not offered as an alternate");
  });
}

test("a catalog sweep emits each same-labelled requisition as its own row", async () => {
  const token = "ident-sweep";
  twoRequisitionBoard(token, 0);
  const emitted: Job[] = [];
  await catalogSweep(
    { roles: ["QA Engineer"], sources: ["greenhouse"], freshness_hours: 24, max_age_ms: 0 },
    catalog(token),
    { onJob: (j) => emitted.push(j) },
  );
  assert.deepEqual(emitted.map((j) => j.apply_url).sort(), [gh(token, 111), gh(token, 222)]);
});

test("expand_boards still groups same-labelled requisitions for presentation", async () => {
  const token = "ident-present";
  twoRequisitionBoard(token, 0);
  const result = await expandBoards({ boards: [{ source: "greenhouse", token }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1);
  assert.equal((result.jobs[0]!.alternate_urls ?? []).length, 1);
});

// Finding 2: Workable shortcodes are an identity.

const workable = (code: string) => `https://apply.workable.com/acme/j/${code}/`;

test("Workable apply links resolve to Workable and carry their shortcode as the posting id", () => {
  assert.equal(sourceForUrl(workable("AFDEABCF12")), "workable");
  assert.equal(postingIdOf(workable("AFDEABCF12")), "afdeabcf12");
  assert.equal(postingIdOf("https://apply.workable.com/j/DEAFBABA34"), "deafbaba34");
  assert.notEqual(postingIdOf(workable("AFDEABCF12")), postingIdOf(workable("DEAFBABA34")));
});

test("two first-party links without a stated id are separate requisitions until proven otherwise", () => {
  const a = job("https://jobs.example-ats.test/acme/qa-engineer", { source: "greenhouse" });
  const b = job("https://jobs.example-ats.test/acme/qa-engineer-austin", { source: "greenhouse" });
  assert.equal(sameRequisition(a, b), false);
  // The board URL and the employer page with gh_jid stay one posting.
  const board = job(gh("acme", 4321));
  const embed = job("https://acme.example/careers?gh_jid=4321", { source: "greenhouse" });
  assert.equal(sameRequisition(board, embed), true);
});

test("a stream never moves one Workable job's pay onto another", () => {
  const [a, b] = ["AFDEABCF12", "DEAFBABA34"].map((code) => job(workable(code), { source: "workable" }));
  const stream = new JobStream();
  stream.add(a!);
  stream.add(b!);
  stream.revise({ ...b!, salary: "$150k" });
  const byUrl = new Map(stream.jobs.map((j) => [j.apply_url, j.salary]));
  assert.equal(stream.jobs.length, 2);
  assert.equal(byUrl.get(a!.apply_url), null);
  assert.equal(byUrl.get(b!.apply_url), "$150k");
});

test("a pay revision needs the same link or a proven id", () => {
  const held = job("https://acme.example/careers/qa", { source: "web" });
  const stream = new JobStream();
  stream.add(held);
  assert.equal(stream.revise({ ...held, apply_url: "https://acme.example/careers/qa-2", salary: "$99k" }), undefined);
  assert.equal(stream.jobs[0]!.salary, null);
});

for (const staleFirst of [true, false]) {
  test(`verify_jobs keeps the fresh Workable job when the stale one comes ${staleFirst ? "first" : "second"}`, async () => {
    const [stale, fresh] = [workable("AFDEABCF12"), workable("DEAFBABA34")];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      const datePosted = url === stale ? STALE : NOW;
      return new Response(
        `<script type="application/ld+json">${JSON.stringify({
          "@context": "https://schema.org",
          "@type": "JobPosting",
          title: "QA Engineer",
          hiringOrganization: { name: "Acme" },
          datePosted,
        })}</script><h1>QA Engineer</h1>`,
      );
    }) as typeof fetch;
    const urls = staleFirst ? [stale, fresh] : [fresh, stale];
    const result = await verifyJobs({ urls, freshness_hours: 24 });
    assert.deepEqual(
      result.jobs.map((j) => j.apply_url),
      [fresh],
    );
    assert.deepEqual(
      result.rejected.map((r) => r.url),
      [stale],
    );
  });
}

// Finding 4: reconciliation keeps what the caller passed.

test("reconciling never adds an alternate the caller left out and keeps their stated pay", () => {
  const passed = job(gh("acme", 111), { link_status: "confirmed", salary: "$123k" });
  const held = job(gh("acme", 111), { alternate_urls: [gh("acme", 222)] });
  const [out] = reconcileWithSweep([passed], [held]).jobs;
  assert.equal(out!.salary, "$123k");
  assert.deepEqual(out!.alternate_urls ?? [], []);
  assert.equal(out!.link_status, "confirmed");
});

test("reconciling keeps an alternate the caller passed and takes pay only the sweep found", () => {
  const passed = job(gh("acme", 111), { link_status: "confirmed", alternate_urls: [gh("acme", 222)] });
  const held = job(gh("acme", 111), { salary: "$140k" });
  const [out] = reconcileWithSweep([passed], [held]).jobs;
  assert.deepEqual(out!.alternate_urls, [gh("acme", 222)]);
  assert.equal(out!.salary, "$140k");
  assert.equal(out!.link_status, "confirmed");
});

test("a report row with no link status carries no link badge", () => {
  const html = renderReport({ jobs: [job(gh("acme", 444))] });
  assert.doesNotMatch(html, /link not checked|link unconfirmed<\/span>/);
  const confirmed = renderReport({ jobs: [job(gh("acme", 444), { link_status: "confirmed" })] });
  assert.doesNotMatch(confirmed, /link not checked|link unconfirmed<\/span>/);
});

test("render_report with a sweep id keeps the passed links and pay", async () => {
  const previous = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = tempDir("bjs-ident-");
  const token = "ident-report";
  const server = createServer();
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  // Listing first arms the client\'s output validation, as a real host does.
  await client.listTools();
  try {
    const handle = startSweep({ roles: ["QA Engineer"], sources: ["greenhouse"] }, async ({ onJob }) => {
      onJob(job(gh(token, 111), { alternate_urls: [gh(token, 222)] }));
      return { boards_read: 1, slice_total: 1 };
    });
    for (let i = 0; i < 100 && getSweep(handle.id)?.status === "running"; i++)
      await new Promise((r) => setTimeout(r, 10));
    resetRateLimits();
    const result = await client.callTool({
      name: "render_report",
      arguments: {
        jobs: [job(gh(token, 111), { link_status: "confirmed", salary: "$123,000" })],
        sweep_id: handle.id,
        open: false,
      },
    });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const html = readFileSync((result.structuredContent as { path: string }).path, "utf8");
    assert.ok(html.includes("$123,000"), "the supplied pay survives");
    assert.ok(!html.includes(gh(token, 222)), "an omitted requisition is not restored");
  } finally {
    resetSweeps();
    await client.close();
    await server.close();
    if (previous === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = previous;
  }
});

// Finding 7: a redirect to a different requisition is not a live posting.

function landing(to: string, body: string) {
  globalThis.fetch = (async () => Object.defineProperty(new Response(body), "url", { value: to })) as typeof fetch;
}

test("a redirect to a different posting id is dead even when the title matches", async () => {
  landing(
    "https://example.org/careers?gh_jid=8888888",
    '<h1>QA Engineer</h1><a href="?gh_jid=8888888">QA Engineer</a>',
  );
  const verdict = await checkLiveness("https://example.org/careers?gh_jid=7777777", "QA Engineer");
  assert.equal(verdict.live, false);
});

test("a listing page that shows only the title after dropping the id is unconfirmed, not live", async () => {
  landing("https://example.org/careers", '<h1>Open roles</h1><a href="?gh_jid=8888888">QA Engineer</a>');
  const verdict = await checkLiveness("https://example.org/careers?gh_jid=7777777", "QA Engineer");
  assert.ok(verdict.blocked === true || verdict.live === false, JSON.stringify(verdict));
  assert.notDeepEqual(verdict, { live: true, finalUrl: "https://example.org/careers" });
});

test("an id that only appears inside a longer number is not evidence of the posting", async () => {
  landing("https://example.org/careers", '<a href="?gh_jid=177777771">Other role</a>');
  const verdict = await checkLiveness("https://example.org/careers?gh_jid=7777777");
  assert.equal(verdict.live, false);
});

test("a canonical rewrite from a query id to the same id in the path stays live", async () => {
  landing("https://example.org/careers/jobs/7777777-qa-engineer", "<h1>QA Engineer</h1>Apply");
  const verdict = await checkLiveness("https://example.org/careers?gh_jid=7777777", "QA Engineer");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, undefined);
});

test("a listing page that still links the requested id is live", async () => {
  landing("https://example.org/careers", '<h1>Open roles</h1><a href="?gh_jid=7777777">QA Engineer</a>');
  const verdict = await checkLiveness("https://example.org/careers?gh_jid=7777777", "QA Engineer");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, undefined);
});
