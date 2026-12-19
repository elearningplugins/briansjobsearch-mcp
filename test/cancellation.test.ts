import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { createSweepRunner } from "../src/core/sweepRunner.js";
import { startSweep, cancelSweep, getSweep, listSweeps, resetSweeps } from "../src/core/sweepJobs.js";
import { withAbortSignal } from "../src/core/deadline.js";
import { httpFetch } from "../src/core/http.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review 0.4.7 findings 3 and 6: cancelled work stops, and a sweep is never started without its id reaching the caller. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetSweeps();
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();
const noRefresh = { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} };

const payJob = (i: number): Job => ({
  id: `pay-${i}`,
  company: "Acme",
  title: `QA Engineer ${i}`,
  source: "greenhouse",
  location: "Austin",
  remote: false,
  apply_url: `https://job-boards.greenhouse.io/cancel-acme/jobs/${500 + i}`,
  posted_at: NOW,
  freshness_confidence: "high",
  salary: null,
  snippet: "QA",
});

const catalog: CatalogRow[] = [{ source: "greenhouse", token: "cancel-acme", name: "Acme", country: "", industry: "" }];

test("cancelling a sweep during its salary pass starts no further requests and leaves its snapshot unchanged", async () => {
  const jobs = Array.from({ length: 12 }, (_, i) => payJob(i));
  let cancelled = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Array<{ afterCancel: boolean; signal?: AbortSignal | null }> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ afterCancel: cancelled, signal: init?.signal });
    await held;
    return Response.json({ content: "$120,000 a year" });
  }) as typeof fetch;
  const input = { roles: ["QA Engineer"], sources: ["greenhouse"], freshness_hours: 24, exhaustive: true };
  const handle = startSweep(
    input,
    createSweepRunner(input, {
      catalog,
      expand: async () => ({ jobs: jobs.map((j) => ({ ...j })), warnings: [] }),
      boardRefresh: noRefresh as never,
    }),
  );
  for (let i = 0; i < 200 && !calls.length; i++) await delay(5);
  assert.ok(calls.length > 0, "the salary pass started");
  assert.equal(cancelSweep(handle.id), "cancelled");
  cancelled = true;
  const first = getSweep(handle.id)!;
  const salariesBefore = first.jobs.map((j) => j.salary);
  release();
  await delay(300);
  const second = getSweep(handle.id)!;
  assert.equal(calls.filter((c) => c.afterCancel).length, 0, "no request starts after cancellation");
  assert.ok(
    calls.every((c) => c.signal?.aborted),
    "every in-flight request was aborted",
  );
  assert.deepEqual(
    second.jobs.map((j) => j.salary),
    salariesBefore,
    "the cancelled snapshot does not change",
  );
  assert.equal(second.revision, first.revision);
});

test("an explicit request signal still obeys the cancellation around it", async () => {
  const parent = new AbortController();
  const inner = new AbortController();
  let sent = 0;
  globalThis.fetch = (async () => {
    sent++;
    return new Response("ok");
  }) as typeof fetch;
  parent.abort();
  await assert.rejects(
    withAbortSignal(AbortSignal.any([parent.signal]), () =>
      httpFetch("https://example.org/x", { signal: inner.signal, retries: 0 }),
    ),
  );
  const outer = new AbortController();
  await assert.rejects(
    withAbortSignal(outer.signal, async () => {
      outer.abort();
      return httpFetch("https://example.org/y", { signal: inner.signal, retries: 0 });
    }),
  );
  assert.equal(sent, 0);
});

test("a budgeted index search stops when the caller is cancelled", async () => {
  const ctrl = new AbortController();
  const calls: Array<{ afterAbort: boolean; signal?: AbortSignal | null }> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ afterAbort: ctrl.signal.aborted, signal: init?.signal });
    if (calls.length === 1) ctrl.abort();
    await delay(10);
    return Response.json({ jobs: [] });
  }) as typeof fetch;
  await withAbortSignal(ctrl.signal, () =>
    vendorSearch(
      {
        roles: ["QA Engineer", "Product Manager", "Designer"],
        sources: ["workable"],
        budget_ms: 8_000,
        widen_roles: false,
      },
      { record: () => {} },
    ),
  ).catch(() => undefined);
  assert.equal(calls.filter((c) => c.afterAbort).length, 0, "no request starts after cancellation");
  assert.ok(calls[0]!.signal?.aborted, "the request in flight was aborted");
});

// Finding 6: a plan that cannot carry its sweep id starts no sweep.

test("plan_search under a small response cap still returns the id of the sweep it started", () => {
  let started = 0;
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["greenhouse"], full_sweep: true },
    {
      maxBytes: 4_500,
      startFullSweep: () => {
        started++;
        return { id: "3810f327-038e-4bda-be92-ded1e39b11ee", status: "running" };
      },
    },
  );
  assert.equal(started, 1);
  assert.equal(plan.sweep_id, "3810f327-038e-4bda-be92-ded1e39b11ee");
  assert.ok(Buffer.byteLength(JSON.stringify(plan, null, 2)) <= 4_500, "the trimmed plan fits");
  assert.ok((plan.omitted_searches ?? 0) > 0, "the trim is counted");
});

test("plan_search starts nothing when even a minimal answer would not fit", () => {
  let started = 0;
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["greenhouse"], full_sweep: true },
    {
      maxBytes: 600,
      startFullSweep: () => {
        started++;
        return { id: "never", status: "running" };
      },
    },
  );
  assert.equal(started, 0, "no sweep was started");
  assert.equal(plan.full_sweep, false);
  assert.equal(plan.sweep_id, undefined);
  assert.equal(listSweeps().length, 0);
});

test("requests already waiting for their turn at a host do not start once their caller is cancelled", async () => {
  const ctrl = new AbortController();
  const calls: Array<{ afterAbort: boolean }> = [];
  globalThis.fetch = (async () => {
    calls.push({ afterAbort: ctrl.signal.aborted });
    // The first request's own handling cancels the run, as cancel_sweep does while lookups are in flight.
    if (calls.length === 1) ctrl.abort();
    await delay(10);
    return Response.json({ ok: true });
  }) as typeof fetch;
  await withAbortSignal(ctrl.signal, () =>
    Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => httpFetch(`https://queued.example.org/${i}`, { retries: 0 })),
    ),
  );
  assert.equal(calls.filter((c) => c.afterAbort).length, 0, "no request starts after cancellation");
});
