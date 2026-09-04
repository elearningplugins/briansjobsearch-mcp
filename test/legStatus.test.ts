import test from "node:test";
import assert from "node:assert/strict";

import { LegTracker, isTerminal, TERMINAL_STATES } from "../src/core/legStatus.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import type { LegStatus, LegUpdate } from "../src/core/legStatus.js";
import type { Job } from "../src/core/types.js";

const noWellfound = async () => ({
  jobs: [],
  warnings: [],
  meta: { pages: [], rate_limited: false, urls_found: 0, urls_verified: 0, jobs: 0, elapsed_ms: 0 },
});
const noVendor = async () => ({
  jobs: [], boards: [], warnings: [],
  meta: { queries: 0, platforms: [], elapsed_ms: 0, exhausted: true },
});

function collect() {
  const legs = new Map<string, LegStatus>();
  const onLeg = (leg: string, label: string, update: LegUpdate) => {
    legs.set(leg, { leg, label, state: "pending", ...legs.get(leg), ...update });
  };
  return { legs, onLeg };
}

async function runSweep(input: Parameters<typeof createSweepRunner>[0], deps: Parameters<typeof createSweepRunner>[1] = {}) {
  const { legs, onLeg } = collect();
  const warnings: string[] = [];
  const jobs: Job[] = [];
  const runner = createSweepRunner(input, {
    catalog: [],
    wellfound: noWellfound,
    vendorSearch: noVendor as never,
    boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
    ...deps,
  });
  await runner({ onJob: (j) => jobs.push(j), onProgress: () => {}, onWarning: (w) => warnings.push(w), onLeg });
  return { legs, warnings, jobs };
}

test("a terminal state is one a leg does not leave", () => {
  assert.deepEqual(TERMINAL_STATES, ["complete", "capped", "failed", "skipped"]);
  assert.equal(isTerminal("running"), false);
  assert.equal(isTerminal("pending"), false);
});

test("a leg's elapsed time is measured from when it started running", () => {
  let clock = 1000;
  const tracker = new LegTracker(() => clock);
  tracker.register("catalog", "Catalog");
  tracker.update("catalog", { state: "running" });
  clock = 1500;
  tracker.update("catalog", { state: "complete" });
  const leg = tracker.list()[0]!;
  assert.equal(leg.elapsed_ms, 500);
  assert.equal(tracker.settled, true);
});

test("legs keep the order they were registered in, so a status list does not reshuffle", () => {
  const tracker = new LegTracker();
  tracker.register("a", "A");
  tracker.register("b", "B");
  tracker.update("a", { state: "complete" });
  assert.deepEqual(tracker.list().map((l) => l.leg), ["a", "b"]);
  assert.equal(tracker.settled, false);
});

// A run one second in must show the whole shape of itself, not the legs that
// happen to have started.
test("every leg is declared before any of them runs", async () => {
  const { legs } = await runSweep({ roles: ["QA Engineer"], exhaustive: false });
  for (const id of ["smartrecruiters-index", "workable-index", "wellfound-roles", "catalog"]) {
    assert.ok(legs.has(id), `${id} is declared`);
  }
});

// "Not searched" and "searched and found nothing" are different answers.
test("a leg that was not selected is skipped with the reason", async () => {
  const { legs } = await runSweep({ roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: false });
  const wellfound = legs.get("wellfound-roles")!;
  assert.equal(wellfound.state, "skipped");
  assert.match(wellfound.detail ?? "", /not selected by sources: greenhouse/);
  // The catalog is cross-cutting: naming Greenhouse still reads Greenhouse boards.
  assert.notEqual(legs.get("catalog")!.state, "skipped");
});

// Capped is not complete. A caller reading "complete" on a leg that stopped
// against its budget takes unsearched titles for absent ones.
test("an index leg that stopped against its budget is capped, not complete", async () => {
  const { legs } = await runSweep(
    { roles: ["QA Engineer"], exhaustive: false },
    {
      vendorSearch: (async () => ({
        jobs: [], boards: [], warnings: [],
        meta: { queries: 7, platforms: ["smartrecruiters"], elapsed_ms: 10, exhausted: false },
      })) as never,
    },
  );
  const leg = legs.get("smartrecruiters-index")!;
  assert.equal(leg.state, "capped");
  assert.equal(leg.requests, 7);
  assert.match(leg.detail ?? "", /overrun the vendor budget/);
});

test("a Wellfound leg that was rate-limited is capped and says so", async () => {
  const { legs } = await runSweep(
    { roles: ["QA Engineer"], exhaustive: false },
    {
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: { pages: [{ url: "p", status: 429, postings: 0, kept: 0 }], rate_limited: true, urls_found: 2, urls_verified: 0, jobs: 0, elapsed_ms: 1 },
      }),
    },
  );
  const leg = legs.get("wellfound-roles")!;
  assert.equal(leg.state, "capped");
  assert.equal(leg.rate_limited, true);
  assert.equal(leg.candidates, 2);
});

// The failure mode #74 exists to remove: the catalog is the longest leg and the
// likeliest to die, and the jobs the other legs published are real.
test("a failed catalog leg does not fail the run", async () => {
  const { legs, warnings, jobs } = await runSweep(
    { roles: ["QA Engineer"], exhaustive: false },
    {
      wellfound: async () => ({
        jobs: [{
          id: "1", title: "QA Engineer", company: "Acme", location: "Remote", remote: true,
          workplace: "remote", posted_at: "2026-09-04T00:00:00.000Z", freshness_confidence: "high",
          source: "wellfound", apply_url: "https://wellfound.com/jobs/1-qa", snippet: "", salary: null,
        } as Job],
        warnings: [],
        meta: { pages: [], rate_limited: false, urls_found: 1, urls_verified: 1, jobs: 1, elapsed_ms: 1 },
      }),
      sweep: (async () => { throw new Error("catalog exploded"); }) as never,
    },
  );
  assert.equal(legs.get("catalog")!.state, "failed");
  assert.match(legs.get("catalog")!.detail ?? "", /catalog exploded/);
  assert.equal(jobs.length, 1, "what the other legs found survives");
  assert.match(warnings.join(" "), /jobs already found stand/);
});

test("the sweep view carries the leg statuses and a search_id alias", async () => {
  const { startSweep, getSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  const { sweepResultsStructured } = await import("../src/mcp/sweepResultsResponse.js");
  resetSweeps();
  const handle = startSweep({ roles: ["QA Engineer"] }, async ({ onLeg }) => {
    onLeg?.("catalog", "Catalog", { state: "running" });
    onLeg?.("catalog", "Catalog", { state: "complete", candidates: 12, unit: "boards" });
    return { boards_read: 12, slice_total: 12 };
  });
  await new Promise((r) => setTimeout(r, 10));
  const view = getSweep(handle.id)!;
  assert.deepEqual(view.meta.legs.map((l) => [l.leg, l.state]), [["catalog", "complete"]]);

  const payload = JSON.parse(sweepResultsStructured(view, { next_step: "go" }).content[0]!.text!);
  assert.equal(payload.search_id, view.id, "the same run under the comprehensive-run name");
  assert.equal(payload.id, view.id, "and still under the name existing clients pass");
  resetSweeps();
});
