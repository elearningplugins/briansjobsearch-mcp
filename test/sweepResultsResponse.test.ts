import test from "node:test";
import assert from "node:assert/strict";

import type { SweepView } from "../src/core/sweepJobs.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import { structuredResult } from "../src/mcp/toolResult.js";

function fakeJob(i: number, snippet = "x".repeat(200)) {
  return {
    id: `job-${i}`,
    title: `Software Engineer ${i}`,
    company: "Example Corp",
    location: "Remote",
    remote: true,
    posted_at: "2026-08-30T12:00:00.000Z",
    freshness_confidence: "high" as const,
    source: "greenhouse",
    apply_url: `https://boards.greenhouse.io/example/jobs/${i}`,
    snippet,
    salary: null,
  };
}

/** Models lookupSweep: jobs are record.jobs.slice(since), next_cursor is record length. */
function fakeSweepView(totalJobs: number, since = 0): SweepView {
  const jobs = Array.from({ length: totalJobs }, (_, i) => fakeJob(i));
  return {
    id: "sweep-test-id",
    status: "done",
    jobs: jobs.slice(since),
    warnings: [],
    cursors: jobs.map((_, i) => i),
    next_cursor: totalJobs,
    meta: {
      roles: ["Engineer"],
      boards_read: 10,
      slice_total: 100,
      found: totalJobs,
      elapsed_ms: 1000,
      exhaustive: true,
      superseded: 0,
      duplicates: 0,
      merged: 0,
      legs: [],
    },
  };
}

test("structuredResult marks oversized payloads as isError instead of omitting structuredContent", () => {
  const out = structuredResult({ big: "x".repeat(2_000_100) });
  assert.equal("isError" in out && out.isError, true);
  assert.equal("structuredContent" in out, false);
  assert.match(out.content[0]!.text, /size limit/i);
});

test("sweepResultsStructured paginates jobs and sets next_cursor to since plus returned count", () => {
  const since = 0;
  const view = fakeSweepView(40, since);
  const out = sweepResultsStructured(view, {
    next_step: "Finished.",
    max_bytes: 4_000,
  });
  assert.notEqual("isError" in out && out.isError, true);
  assert.ok("structuredContent" in out);
  const body = out.structuredContent as unknown as SweepView & { next_step: string };
  assert.ok(body.jobs.length > 0);
  assert.ok(body.jobs.length < view.jobs.length);
  assert.equal(body.next_cursor, since + body.jobs.length);
  assert.match(body.next_step, new RegExp(`since: ${body.next_cursor}`));
});

test("sweepResultsStructured keeps next_cursor at the sweep total when the full page fits", () => {
  const since = 2;
  const view = fakeSweepView(5, since);
  const out = sweepResultsStructured(view, {
    next_step: "Still reading.",
    max_bytes: 8_000,
  });
  assert.ok("structuredContent" in out);
  const body = out.structuredContent as unknown as SweepView & { next_step: string };
  assert.equal(body.jobs.length, view.jobs.length);
  assert.equal(body.next_cursor, view.next_cursor);
});

test("one job larger than max_bytes is refused without moving the cursor or hanging", () => {
  const view: SweepView = {
    id: "sweep-big-job",
    status: "done",
    jobs: [fakeJob(0, "x".repeat(10_000))],
    warnings: [],
    cursors: [0],
    next_cursor: 1,
    meta: {
      roles: ["Engineer"],
      boards_read: 1,
      slice_total: 1,
      found: 1,
      elapsed_ms: 100,
      exhaustive: true,
      superseded: 0,
      duplicates: 0,
      merged: 0,
      legs: [],
    },
  };
  const out = sweepResultsStructured(view, { next_step: "Done.", max_bytes: 500 });
  // An empty page here used to carry next_cursor 1, so a client following it never saw job 0 at all.
  assert.ok(!("structuredContent" in out), "no page, so no cursor to follow past the job");
  assert.equal("isError" in out && out.isError, true);
  assert.match(out.content[0].text, /cursor 0/);
  assert.match(out.content[0].text, /since: 1/);
});
