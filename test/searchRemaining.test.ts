import test from "node:test";
import assert from "node:assert/strict";

import { runPlanSearch } from "../src/core/planSearchRun.js";
import { MAX_PLANNED_SEARCHES, MAX_PLANNED_DISCOVERY } from "../src/core/searchPlan.js";
import { jsonByteSize } from "../src/mcp/toolResult.js";
import { Pacer } from "../src/core/pacer.js";
import { withDeadline } from "../src/core/deadline.js";
import { findJobs } from "../src/core/findJobs.js";
import { RateLimitedError } from "../src/core/http.js";
import { JobStream } from "../src/core/jobStream.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { reconcileWithSweep } from "../src/core/sweepReconcile.js";
import { sweepSlicePreview } from "../src/core/catalogSweep.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";
import type { SweepView } from "../src/core/sweepJobs.js";

/** Regression tests for the remaining parts of review findings 12, 14, 16 and 18. */

/** Fixed, so two copies of one job built a millisecond apart are still identical. */
const POSTED = new Date(Date.now() - 3_600_000).toISOString();

const job = (n: number, extra: Partial<Job> = {}): Job => ({
  id: `j${n}`,
  title: `Engineer ${n}`,
  company: `Company ${n}`,
  location: "Remote",
  remote: true,
  posted_at: POSTED,
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: `https://job-boards.greenhouse.io/c${n}/jobs/${n}`,
  snippet: "",
  salary: null,
  ...extra,
});

const twelveRoles = [
  "QA Engineer",
  "Software Engineer",
  "Product Manager",
  "Data Engineer",
  "Data Scientist",
  "Designer",
  "Engineering Manager",
  "DevOps Engineer",
  "Security Engineer",
  "Technical Writer",
  "Solutions Engineer",
  "Support Engineer",
];

// Finding 16: bound work before starting it.

test("a twelve-role plan fits the default result cap and keeps its sweep handle", () => {
  const plan = runPlanSearch(
    { roles: twelveRoles, sources: ["greenhouse", "lever", "ashby", "workday"], full_sweep: true },
    { startFullSweep: () => ({ id: "sweep-12", status: "running" }) },
  );
  assert.equal(plan.sweep_id, "sweep-12");
  assert.ok(jsonByteSize(plan) < 2_000_000, `${jsonByteSize(plan)} bytes`);
});

test("a one-role plan is capped at a runnable number of searches and says how many it left out", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], full_sweep: true },
    { startFullSweep: () => ({ id: "s", status: "running" }) },
  );
  assert.ok(plan.searches.length <= MAX_PLANNED_SEARCHES, `${plan.searches.length} searches`);
  assert.ok(plan.board_discovery.length <= MAX_PLANNED_DISCOVERY, `${plan.board_discovery.length} sweeps`);
  assert.ok((plan.omitted_searches ?? 0) > 0, "the cut is stated");
  assert.ok(
    plan.guidance.some((g) => /left out|omitted/i.test(g)),
    "guidance names the cut",
  );
  assert.ok(!plan.guidance.some((g) => /run every query/i.test(g)), "never asks for every query");
});

test("sweep starts share one admission limit, and a refused start still returns the plan", () => {
  const store = new InMemorySweepStore({ startBurst: 2, startRefillMs: 60_000 });
  const never = () => new Promise<never>(() => {});
  const started = ["a", "b", "c"].map((role) => store.start({ roles: [role] }, never));
  assert.deepEqual(
    started.map((h) => h.status),
    ["running", "running", "rejected"],
  );
  assert.match(started[2]!.rejection_reason ?? "", /started recently|wait/i);
  // An equivalent request joins the running sweep rather than spending a start.
  assert.equal(store.start({ roles: ["a"] }, never).status, "running");
  store.reset();
});

// Finding 14: disclose the slice before kickoff.

const rows: CatalogRow[] = [
  { name: "A", source: "greenhouse", token: "a", industry: "computer software", country: "united states" },
  { name: "B", source: "greenhouse", token: "b", industry: "", country: "" },
  { name: "C", source: "greenhouse", token: "c", industry: "banking", country: "germany" },
];

test("a sweep preview counts the slice and the unclassified boards it keeps", () => {
  const nowhere = sweepSlicePreview({ roles: ["x"], country: "atlantis" }, rows);
  assert.deepEqual(nowhere, { boards: 1, unclassified: 1, include_unclassified: true });
  const strict = sweepSlicePreview({ roles: ["x"], country: "atlantis", include_unclassified: false }, rows);
  assert.deepEqual(strict, { boards: 0, unclassified: 0, include_unclassified: false });
});

test("plan_search states the sweep's slice size before work starts", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["greenhouse"], catalog_country: "atlantis", full_sweep: true },
    { startFullSweep: () => ({ id: "s", status: "running" }), catalog: rows },
  );
  assert.deepEqual(plan.sweep_slice, { boards: 1, unclassified: 1, include_unclassified: true });
  assert.ok(
    plan.guidance.some((g) => /1 board/.test(g) && /no recorded/i.test(g)),
    plan.guidance.join(" | "),
  );
});

// Finding 18: pacing must not hold a search hostage.

test("a challenge's cooloff wait ends when the caller's deadline does", async () => {
  const pacer = new Pacer({ intervalMs: 0, cooloffMs: 300_000 });
  await pacer.challenged();
  const begun = Date.now();
  await assert.rejects(withDeadline(30, () => pacer.wait()));
  assert.ok(Date.now() - begun < 2_000, `${Date.now() - begun} ms`);
});

test("a provider challenging serial queries is abandoned without waiting out a cooloff", async () => {
  process.env.BJS_COOLOFF_MS = "300000";
  try {
    const begun = Date.now();
    const result = await findJobs(
      { roles: ["QA Engineer", "SDET", "Test Engineer"], sources: ["greenhouse"], use_catalog: false },
      {
        provider: {
          name: "fixture",
          concurrency: 1,
          search: async () => {
            throw new RateLimitedError("https://search.example/");
          },
        },
      },
    );
    assert.ok(Date.now() - begun < 5_000, `${Date.now() - begun} ms`);
    assert.ok(
      result.warnings.some((w) => /Stopped searching/.test(w)),
      result.warnings.join(" | "),
    );
  } finally {
    delete process.env.BJS_COOLOFF_MS;
  }
});

// Finding 12: polling reconstructs the final set.

test("a revision below the cursor is delivered to a client that already read the job", () => {
  const stream = new JobStream();
  stream.add(job(1));
  stream.add(job(2));
  const firstRevision = stream.revision;
  stream.revise(job(1, { salary: "$100,000 - $120,000" }));
  const { revised, retired } = stream.revisionsSince(2, firstRevision);
  assert.deepEqual(
    revised.map((r) => [r.index, r.job.salary]),
    [[0, "$100,000 - $120,000"]],
  );
  assert.deepEqual(retired, []);
});

test("a client applying revisions and retirements ends with exactly the final set", () => {
  const stream = new JobStream();
  const held = new Map<number, Job>();
  let cursor = 0;
  let revision = 0;
  const poll = () => {
    for (const { index, job: j } of stream.entriesSince(cursor)) held.set(index, j);
    const delta = stream.revisionsSince(cursor, revision);
    for (const { index, job: j } of delta.revised) held.set(index, j);
    for (const index of delta.retired) held.delete(index);
    cursor = stream.length;
    revision = stream.revision;
  };
  stream.add(job(1));
  stream.add(job(2, { apply_url: "https://example.org/other/2" }));
  poll();
  stream.revise(job(1, { salary: "$90,000" }));
  // The ATS copy of job 2 shares its identity, proving the two were one posting: a better copy supersedes it.
  stream.add(job(2, { snippet: "A longer snippet than before" }));
  stream.add(job(3));
  poll();
  // One record carrying slot 1's link and slot 2's identity proves those two were one posting, so the later slot retires.
  stream.add(job(3, { apply_url: "https://example.org/other/2", snippet: "The longest snippet of them all, by far" }));
  poll();
  assert.deepEqual(
    [...held.values()].map((j) => [j.title, j.salary]).sort(),
    stream.jobs.map((j) => [j.title, j.salary]).sort(),
  );
});

test("a sweep page carries revisions and the revision to poll from next", () => {
  const view = {
    id: "v",
    status: "done",
    cursors: [],
    next_cursor: 2,
    jobs: [],
    revision: 5,
    revised: [job(1, { salary: "$1" })],
    revised_cursors: [0],
    retired: [1],
    meta: {},
    warnings: [],
  } as unknown as SweepView;
  const out = sweepResultsStructured(view, { next_step: "Finished" });
  assert.ok("structuredContent" in out);
  const body = out.structuredContent as Record<string, unknown>;
  assert.equal(body.revision, 5);
  assert.deepEqual(body.retired, [1]);
  assert.equal((body.revised as Job[])[0]?.salary, "$1");
});

test("a report built from a sweep uses the sweep's final copy of each job", () => {
  const final = [job(1, { salary: "$100,000" }), job(2)];
  const fromClient = [job(1), job(2), job(9)];
  const merged = reconcileWithSweep(fromClient, final);
  assert.equal(merged.jobs.find((j) => j.id === "j1")?.salary, "$100,000");
  assert.equal(merged.jobs.length, 3, "jobs from outside the sweep stay");
  assert.equal(merged.updated, 1);
});

test("the sweep's final copy keeps the link status verify_jobs gave the caller's copy", () => {
  const final = [job(1, { salary: "$100,000" })];
  const merged = reconcileWithSweep([job(1, { link_status: "unconfirmed" })], final);
  assert.equal(merged.jobs[0]?.salary, "$100,000");
  assert.equal(merged.jobs[0]?.link_status, "unconfirmed");
});

// Staff review finding 2: reconciliation and pay updates matched on the fuzzy label, so one requisition's verification and pay landed on another.
const twin = (n: number, extra: Partial<Job> = {}): Job =>
  job(n, {
    title: "Senior SDET",
    company: "Acme",
    location: "Austin, TX",
    apply_url: `https://job-boards.greenhouse.io/acme/jobs/${n}`,
    ...extra,
  });

test("reconciling two requisitions with one label keeps each link, its status and its pay", () => {
  const a = twin(1, { link_status: "confirmed" });
  const b = twin(2, { link_status: "unconfirmed" });
  const final = [twin(2, { salary: "$200,000" })];
  const out = reconcileWithSweep([a, b], final).jobs;
  assert.deepEqual(
    out.map((j) => [j.apply_url, j.link_status, j.salary]),
    [
      [a.apply_url, "confirmed", null],
      [b.apply_url, "unconfirmed", "$200,000"],
    ],
  );
});

test("pay found for one requisition never lands on another with the same label", () => {
  const stream = new JobStream();
  stream.add(twin(1));
  stream.add(twin(2));
  stream.revise(twin(2, { salary: "$200,000" }));
  const held = stream.jobs;
  const first = held.find((j) => j.apply_url === twin(1).apply_url);
  assert.equal(first?.salary ?? null, null, "requisition 1 stated no pay");
});
