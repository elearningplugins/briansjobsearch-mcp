import test from "node:test";
import assert from "node:assert/strict";

import { createSweepRunner, startFullSweep, sweepInputFromFindJobs } from "../src/core/sweepRunner.js";

test("full sweep input widens roles broadly and documents the filter contract", () => {
  const sweep = sweepInputFromFindJobs({
    roles: ["QA"],
    freshness_hours: 24,
    sources: ["greenhouse"],
    seniority: "senior",
    keywords: ["playwright"],
  });
  assert.ok(sweep.roles.includes("Test Engineer"));
  assert.ok(sweep.roles.includes("Software Engineer in Test"));
  assert.equal(sweep.role_breadth, "broad");
  assert.equal(sweep.widen_roles, false);
  assert.deepEqual(sweep.sources, ["greenhouse"]);
  assert.ok(sweep.filter_contract);
  assert.equal(sweep.filter_contract!.applies.freshness_hours, 24);
  assert.ok(sweep.filter_contract!.not_applied.includes("seniority"));
  assert.ok(sweep.filter_contract!.not_applied.includes("keywords"));
});

test("startFullSweep rejects whitespace-only roles", () => {
  const handle = startFullSweep({ roles: ["   ", "\t"] });
  assert.equal(handle.status, "rejected");
  assert.match(handle.rejection_reason ?? "", /No roles were provided/);
  assert.equal(handle.id, "");
});

test("createSweepRunner throws when the abort signal is already set", async () => {
  const runner = createSweepRunner({ roles: ["QA Engineer"], sources: ["greenhouse"] });
  const ac = new AbortController();
  ac.abort(new Error("cancelled"));
  await assert.rejects(
    () => runner({ onJob: () => {}, onProgress: () => {}, signal: ac.signal }),
    /cancelled/,
  );
});

test("createSweepRunner returns catalog sweep board counts", async () => {
  // Bounded on purpose. This reads real boards over the network, and it used to
  // sweep all 7,179 Greenhouse boards exhaustively at concurrency 1 — which is
  // minutes on a good day and was measured at over ten on a bad one, for an
  // assertion about two numbers being numbers. Starting near the end of the
  // slice keeps the exhaustive path under test and the board count small.
  const runner = createSweepRunner({
    roles: ["QA Engineer"],
    sources: ["greenhouse"],
    exhaustive: true,
    start_offset: 7_100,
  });
  const result = await runner({
    onJob: () => {},
    onProgress: () => {},
    signal: undefined,
  });
  assert.equal(typeof result.boards_read, "number");
  assert.equal(typeof result.slice_total, "number");
});

test("a failed cross-company index leg is a warning, not silence", async (t) => {
  // This is the leg that makes a sweep feel fast: two platforms answering for
  // every company on them in one request. When it fails the run does not fail —
  // it goes quiet for as long as the catalog takes to reach a match, which is
  // the "ran for two hours and found nothing" report this answers. Logged at
  // debug, the one observable difference between "working" and "the fast path
  // is gone" was invisible to everyone watching.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async () => {
    throw new Error("smartrecruiters said no");
  }) as unknown as typeof fetch;

  const runner = createSweepRunner({
    roles: ["QA Engineer"],
    sources: ["smartrecruiters"],
    budget_ms: 1,
    limit: 1,
  });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });

  const text = warnings.join(" ");
  // vendorSearch does not throw when a platform refuses it: it returns the
  // failure as a warning and an empty list. Both halves have to reach the
  // caller — the platform's own message, and what losing it costs.
  assert.match(text, /SmartRecruiters search for .* failed/);
  assert.match(text, /cross-company index leg \(smartrecruiters\) returned nothing/);
  assert.match(text, /first result to take much longer/);
});

test("a source filter that covers no index platform says the fast leg is gone", async () => {
  // "greenhouse, lever, ashby" is the most natural request a job seeker makes,
  // and it silently removes the two platforms that answer for every company on
  // them in one request. There is no failure to report, which is exactly why
  // it needed saying: the run is a cold catalog crawl from the first second.
  const runner = createSweepRunner({
    roles: ["QA Engineer"],
    sources: ["greenhouse", "lever", "ashby"],
    budget_ms: 1,
    limit: 1,
  });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.match(warnings.join(" "), /No cross-company index covers greenhouse, lever, ashby/);
});

test("no such warning when the caller named no sources at all", async (t) => {
  // The default covers both index platforms, so there is nothing to say.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  const runner = createSweepRunner({ roles: ["QA Engineer"], budget_ms: 1, limit: 1 });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.equal(/No cross-company index covers/.test(warnings.join(" ")), false);
});
