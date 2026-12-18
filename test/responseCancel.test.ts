import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { fitFindJobs } from "../src/core/findJobs.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import type { FindJobsResult, Job } from "../src/core/types.js";

/** Regression tests for review dd277d0 findings 7 to 9: sweep ids survive a small cap, warnings never block a page, cancelled sweeps stay still. */

const job = (n: number): Job => ({
  id: `j${n}`,
  title: `QA Engineer ${n}`,
  company: `Company ${n}`,
  location: "Remote",
  remote: true,
  posted_at: "2026-12-01T00:00:00.000Z",
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: `https://job-boards.greenhouse.io/c${n}/jobs/${n}`,
  snippet: "x".repeat(150),
  salary: null,
});

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2));

// Finding 7.

test("a find_jobs answer over the cap keeps its sweep id and says how many jobs it left off", () => {
  const result = {
    jobs: Array.from({ length: 10 }, (_, i) => job(i)),
    warnings: ["Full catalog sweep s-1 is running in the background."],
    meta: {
      provider: "fixture",
      queries: [],
      counts: {
        raw_hits: 10,
        after_dedupe: 10,
        after_freshness: 10,
        after_liveness: 10,
        returned: 10,
        unverified_live: 0,
      },
      unverified_urls: [],
      elapsed_ms: 1,
      sweep: { id: "s-1", status: "running" },
    },
  } as unknown as FindJobsResult;
  const fit = fitFindJobs(result, 4_500);
  assert.ok(fit, "a trimmed answer exists");
  assert.ok(size(fit) <= 4_500);
  assert.equal(fit.meta.sweep?.id, "s-1");
  assert.ok((fit.meta.omitted_jobs ?? 0) > 0);
  assert.equal(fit.jobs.length + fit.meta.omitted_jobs!, 10);
  assert.match(fit.warnings[0]!, /left off this answer/);
});

test("a plan-only plan_search under a small cap returns a shorter plan rather than nothing usable", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer", "SDET", "Test Automation Engineer"], full_sweep: false },
    { maxBytes: 4_500 },
  );
  assert.ok(size(plan) <= 4_500, `plan is ${size(plan)} bytes`);
  assert.equal(plan.full_sweep, false);
});

// Finding 8.

function sweepWith(jobs: Job[], warnings: string[]) {
  const store = new InMemorySweepStore();
  const handle = store.start({ roles: ["QA"] } as never, async (ctx) => {
    for (const j of jobs) ctx.onJob(j);
    for (const w of warnings) ctx.onWarning?.(w);
    return { boards_read: 1, slice_total: 1 };
  });
  return { store, id: handle.id };
}

const warning = (i: number) =>
  `Board example-${i} could not be read: HTTP 404 from https://example.org/board/${i}/jobs.`;

test("fifty warnings do not stop a small page from carrying its one job", async () => {
  const { store, id } = sweepWith(
    [job(1)],
    Array.from({ length: 50 }, (_, i) => warning(i)),
  );
  await delay(5);
  const found = store.lookup(id);
  assert.equal(found.kind, "found");
  if (found.kind !== "found") return;
  const page = sweepResultsStructured(found.view, { next_step: "next", max_bytes: 4_500 });
  assert.ok(!("isError" in page && page.isError), JSON.stringify(page.content).slice(0, 300));
  const body = (page as unknown as { structuredContent: { jobs: Job[]; warnings: string[] } }).structuredContent;
  assert.equal(body.jobs.length, 1);
  assert.match(body.warnings.at(-1)!, /more warning\(s\) not shown/);
});

test("a warning-heavy page with no jobs still answers", async () => {
  const { store, id } = sweepWith(
    [],
    Array.from({ length: 50 }, (_, i) => warning(i)),
  );
  await delay(5);
  const found = store.lookup(id);
  if (found.kind !== "found") return assert.fail("missing sweep");
  const page = sweepResultsStructured(found.view, { next_step: "next", max_bytes: 4_500 });
  assert.ok(!("isError" in page && page.isError), JSON.stringify(page.content).slice(0, 300));
});

test("when only the fixed metadata is over the cap, no job is blamed or skipped", async () => {
  const { store, id } = sweepWith([job(1)], []);
  await delay(5);
  const found = store.lookup(id);
  if (found.kind !== "found") return assert.fail("missing sweep");
  const page = sweepResultsStructured(found.view, { next_step: "next", max_bytes: 200 });
  const text = JSON.stringify(page.content);
  assert.doesNotMatch(text, /to skip that one job/);
  assert.match(text, /metadata alone/);
});

// Finding 9.

test("a cancelled sweep's progress and legs stay as cancel_sweep left them", async () => {
  const store = new InMemorySweepStore();
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const handle = store.start({ roles: ["QA"] } as never, async (ctx) => {
    ctx.onLeg?.("catalog", "Catalog", { state: "running" });
    ctx.onProgress({ boards_read: 0, slice_total: 70, jobs: 0 });
    await hold;
    // Workers settling after the abort still report.
    ctx.onProgress({ boards_read: 50, slice_total: 70, jobs: 0 });
    ctx.onLeg?.("catalog", "Catalog", { state: "complete" });
    return { boards_read: 50, slice_total: 70 };
  });
  await delay(5);
  assert.equal(store.cancel(handle.id), "cancelled");
  const first = store.lookup(handle.id);
  release();
  await delay(5);
  const second = store.lookup(handle.id);
  if (first.kind !== "found" || second.kind !== "found") return assert.fail("missing sweep");
  assert.equal(second.view.status, "cancelled");
  assert.equal(second.view.meta.boards_read, first.view.meta.boards_read);
  assert.equal(second.view.meta.elapsed_ms, first.view.meta.elapsed_ms);
  const catalog = second.view.meta.legs.find((l) => l.leg === "catalog");
  assert.equal(catalog?.state, "capped");
  assert.match(catalog?.detail ?? "", /cancelled/);
});
