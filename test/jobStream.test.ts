import test from "node:test";
import assert from "node:assert/strict";

import { JobStream, jobKeys } from "../src/core/jobStream.js";
import { legFilterContracts, buildSweepFilterContract, ALL_FILTERS } from "../src/core/sweepFilterContract.js";
import { sweepInputFromFindJobs } from "../src/core/sweepRunner.js";
import type { Job } from "../src/core/types.js";

function job(over: Partial<Job> = {}): Job {
  return {
    id: "x",
    title: "QA Engineer",
    company: "Acme",
    location: "Remote",
    remote: true,
    workplace: "remote",
    posted_at: "2026-09-04T00:00:00.000Z",
    freshness_confidence: "high",
    source: "greenhouse",
    apply_url: "https://boards.greenhouse.io/acme/jobs/1",
    snippet: "",
    salary: null,
    ...over,
  } as Job;
}

test("a posting arriving twice by the same URL is published once", () => {
  const stream = new JobStream();
  assert.equal(stream.add(job()).outcome, "added");
  assert.equal(stream.add(job()).outcome, "duplicate");
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.duplicates, 1);
});

// The case the exact `job.id || apply_url` key could not see: one opening
// published at an ATS URL and again at the company's own mirror of it.
test("the same opening at two URLs is published once, keeping the first-party copy", () => {
  const stream = new JobStream();
  stream.add(job({ source: "careers-pages", apply_url: "https://acme.com/careers/qa", freshness_confidence: "low" }));
  const second = stream.add(job());
  assert.equal(second.outcome, "superseded");
  assert.equal(second.index, 0, "it replaces in place rather than appending");
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.jobs[0]!.source, "greenhouse");
  assert.equal(stream.superseded, 1);
});

test("an aggregator repost never displaces the first-party posting", () => {
  const stream = new JobStream();
  stream.add(job());
  const repost = stream.add(job({ source: "builtin", apply_url: "https://builtin.com/job/1" }));
  assert.equal(repost.outcome, "duplicate");
  assert.equal(stream.jobs[0]!.source, "greenhouse");
});

// Same title, three real cities. Collapsing these would hide two real jobs.
test("the same title in different places stays three postings", () => {
  const stream = new JobStream();
  for (const [i, place] of ["London", "Toronto", "New York"].entries()) {
    stream.add(job({ location: place, apply_url: `https://boards.greenhouse.io/acme/jobs/${i}` }));
  }
  assert.equal(stream.jobs.length, 3);
});

test("an authoritative timestamp wins over a guess at equal authority", () => {
  const stream = new JobStream();
  stream.add(job({ freshness_confidence: "low", posted_at: null }));
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1?gh_src=x" }));
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.jobs[0]!.freshness_confidence, "high");
});

// A copy with no company name has no fuzzy key. The key it later gains must
// point at the slot it already occupies, or a third arrival opens a second one.
test("a posting that gains a fuzzy key does not open a second slot", () => {
  const stream = new JobStream();
  stream.add(job({ company: "", title: "" }));
  stream.add(job());
  stream.add(job({ apply_url: "https://acme.com/careers/qa" }));
  assert.equal(stream.jobs.length, 1);
});

test("a job is keyed by its URL, and by company+title+location when it has them", () => {
  assert.deepEqual(jobKeys(job({ company: "", title: "" })).length, 1);
  assert.deepEqual(jobKeys(job()).length, 2);
});

// Cursor semantics: a caller polling must never receive one opening twice.
test("polling with a cursor never republishes a logical posting", async () => {
  const { startSweep, getSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();
  let publish: ((job: Job) => void) | null = null;
  let finish: (() => void) | null = null;
  const handle = startSweep({ roles: ["QA Engineer"] }, async ({ onJob }) => {
    publish = onJob;
    await new Promise<void>((resolve) => { finish = resolve; });
    return { boards_read: 0, slice_total: 0 };
  });

  await new Promise((r) => setTimeout(r, 5));
  publish!(job({ source: "careers-pages", apply_url: "https://acme.com/careers/qa", freshness_confidence: "low" }));

  const first = getSweep(handle.id)!;
  assert.equal(first.jobs.length, 1);
  const cursor = first.next_cursor;

  // The better copy of the same opening, arriving from another leg.
  publish!(job());
  const second = getSweep(handle.id, { since: cursor })!;
  assert.deepEqual(second.jobs, [], "the same opening is not handed over again");
  assert.equal(second.meta.superseded, 1);
  assert.equal(second.meta.found, 1);

  // And the held copy is the better one, for the finished result.
  assert.equal(getSweep(handle.id)!.jobs[0]!.source, "greenhouse");
  finish!();
  resetSweeps();
});

// #76: a comprehensive producer must not silently stop at the caller's display
// limit. The exhaustive sweep carries no producer limit at all.
test("a full sweep carries no job limit into its producers", () => {
  const input = sweepInputFromFindJobs({ roles: ["QA Engineer"], limit: 25 });
  assert.equal(input.limit, undefined, "the display limit does not reach the producers");
  assert.equal(input.exhaustive, true);
});

test("each leg states which filters it applied, because the legs disagree", () => {
  const legs = legFilterContracts(undefined);
  const byId = new Map(legs.map((l) => [l.leg, l]));

  // The run-level line says location is not applied. That is right for the
  // catalog and wrong for Wellfound's located browse page.
  assert.ok(byId.get("wellfound-roles")!.applies.includes("location"));
  assert.ok(byId.get("catalog")!.not_applied.includes("location"));
  assert.ok(byId.get("catalog")!.applies.includes("country"));

  for (const leg of legs) {
    assert.equal(
      leg.applies.length + leg.not_applied.length,
      ALL_FILTERS.length,
      `${leg.leg} accounts for every filter`,
    );
    for (const filter of leg.applies) assert.ok(!leg.not_applied.includes(filter));
  }
});

test("narrowing sources narrows the per-leg contract too", () => {
  const legs = legFilterContracts(["greenhouse"]).map((l) => l.leg);
  assert.ok(!legs.includes("wellfound-roles"), "a leg that will not run is not described as running");
  const contract = buildSweepFilterContract(
    { roles: ["QA Engineer"], location: "Austin" },
    { roles: ["QA Engineer"], sources: ["greenhouse"] },
  );
  assert.ok(contract.not_applied.includes("location"));
  assert.ok(contract.legs.length > 0);
});
