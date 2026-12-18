import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { findJobs } from "../src/core/findJobs.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { expandBoardsOutputSchema, findJobsOutputSchema, sweepResultsOutputSchema } from "../src/mcp/outputSchemas.js";
import { urlOf } from "./helpers/urlOf.js";
import type { CatalogRow } from "../src/core/catalog.js";

/** Regression tests for review 77e009a findings 3 to 5: a bounded check never claims an empty search, JOIN keeps pages through a failed body, and partial coverage is structured. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();

/** One Greenhouse board of `count` QA postings, with each posting page answering the status `statusOf` gives it. */
function board(token: string, count: number, statusOf: (n: number) => number, sameLabel = false) {
  const gh = (id: number) => `https://job-boards.greenhouse.io/${token}/jobs/${id}`;
  const checked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io")) {
      if (/\/jobs\/\d+/.test(url)) return Response.json({ content: "QA" });
      return Response.json({
        jobs: Array.from({ length: count }, (_, i) => ({
          id: 1000 + i,
          // Distinct titles in one city, since one title across many cities is collapsed as a single widely advertised role.
          title: sameLabel
            ? "QA Engineer"
            : `QA Engineer ${["Payments", "Search", "Mobile", "Web", "Data", "Infra"][i % 6]} ${i}`,
          company_name: "Acme",
          absolute_url: gh(1000 + i),
          location: { name: "Austin" },
          first_published: NOW,
        })),
      });
    }
    checked.push(url);
    const n = Number(url.split("/").pop()) - 1000;
    return new Response("<h1>QA Engineer</h1>Apply", { status: statusOf(n) });
  }) as typeof fetch;
  const catalog: CatalogRow[] = [{ source: "greenhouse", token, name: "Acme", country: "", industry: "" }];
  return { checked, catalog };
}

const run = (catalog: CatalogRow[], limit: number) =>
  findJobs(
    { roles: ["QA Engineer"], sources: ["greenhouse"], freshness_hours: 24, limit },
    {
      provider: { name: "fixture", search: async () => [] },
      sweep: (input) => catalogSweep({ ...input, max_age_ms: 0 }, catalog),
    },
  );

test("a bounded check that leaves candidates unchecked never says no live postings matched", async () => {
  const { catalog } = board("tail-live", 31, (n) => (n === 30 ? 200 : 404));
  const result = await run(catalog, 1);
  assert.equal(result.meta.counts.not_checked, 1);
  assert.ok(!result.warnings.some((w) => /No live postings matched/.test(w)), JSON.stringify(result.warnings));
  assert.ok(result.warnings.some((w) => /incomplete, not empty/.test(w)));
});

test("an all-dead candidate list that was fully checked is empty", async () => {
  const { catalog } = board("all-dead", 5, () => 404);
  const result = await run(catalog, 1);
  assert.equal(result.meta.counts.not_checked, undefined);
  assert.ok(result.warnings.some((w) => /No live postings matched/.test(w)));
});

test("same-label postings with different link verdicts fill the limit as the answer groups them", async () => {
  const { catalog, checked } = board("mixed", 12, (n) => (n % 2 ? 403 : 200), true);
  const result = await run(catalog, 2);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.meta.counts.not_checked, undefined, JSON.stringify(result.warnings));
  assert.ok(checked.length < 12, `checked ${checked.length} links`);
});

// Finding 4.

const joinPage = (items: object[], pageCount = 2) =>
  `<script type="application/json" id="island-page-data">${JSON.stringify({
    pageData: { jobs: { items, pagination: { pageCount } } },
  })}</script>`;
const first = [{ idParam: "1-qa", title: "QA Engineer", createdAt: NOW }];

test("a JOIN page whose body fails mid-stream keeps the pages already read", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!urlOf(input).includes("?page=2")) return new Response(joinPage(first));
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<html>"));
        controller.error(new TypeError("terminated"));
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "body-fail" }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1, JSON.stringify(result.warnings));
  assert.deepEqual(
    result.meta.boards_partial?.map((b) => b.token),
    ["body-fail"],
  );
});

test("a JOIN page that repeats the first page is a partial read", async () => {
  globalThis.fetch = (async () => new Response(joinPage(first))) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "repeat" }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1);
  assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /repeated/);
});

test("an empty JOIN final page the first page promised is a partial read", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response(urlOf(input).includes("?page=2") ? joinPage([]) : joinPage(first))) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "empty-last" }], max_age_ms: 0 });
  assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /empty/);
});

// Finding 5.

test("sweep_results carries the partial-board count the runner reported", async () => {
  const store = new InMemorySweepStore();
  const handle = store.start({ roles: ["QA"] } as never, async () => ({
    boards_read: 2,
    slice_total: 2,
    boards_partial: 1,
  }));
  await delay(5);
  const found = store.lookup(handle.id);
  if (found.kind !== "found") return assert.fail("missing sweep");
  assert.equal(found.view.meta.boards_partial, 1);
});

test("the output schemas declare the coverage fields the tools return", () => {
  assert.ok("boards_partial" in expandBoardsOutputSchema.meta.shape);
  const catalog = findJobsOutputSchema.meta.shape.catalog.unwrap().shape;
  assert.ok("boards_partial" in catalog && "stopped_by" in catalog);
  assert.ok("boards_partial" in sweepResultsOutputSchema.meta.shape);
});
