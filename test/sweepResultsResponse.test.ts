import test from "node:test";
import assert from "node:assert/strict";

import type { SweepView } from "../src/core/sweepJobs.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import { structuredResult } from "../src/mcp/toolResult.js";

function fakeJob(i: number) {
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
    snippet: "x".repeat(200),
    salary: null,
  };
}

function fakeSweepView(jobCount: number): SweepView {
  return {
    id: "sweep-test-id",
    status: "done",
    jobs: Array.from({ length: jobCount }, (_, i) => fakeJob(i)),
    next_cursor: jobCount,
    meta: {
      roles: ["Engineer"],
      boards_read: 10,
      slice_total: 100,
      found: jobCount,
      elapsed_ms: 1000,
      exhaustive: true,
    },
  };
}

test("structuredResult marks oversized payloads as isError instead of omitting structuredContent", () => {
  const out = structuredResult({ big: "x".repeat(2_000_100) });
  assert.equal("isError" in out && out.isError, true);
  assert.equal("structuredContent" in out, false);
  assert.match(out.content[0]!.text, /size limit/i);
});

test("sweepResultsStructured paginates jobs when the byte cap is small", () => {
  const view = fakeSweepView(40);
  const out = sweepResultsStructured(view, {
    since: 0,
    next_step: "Finished.",
    max_bytes: 4_000,
  });
  assert.notEqual("isError" in out && out.isError, true);
  assert.ok("structuredContent" in out);
  const body = out.structuredContent as unknown as SweepView & { next_step: string };
  assert.ok(body.jobs.length > 0);
  assert.ok(body.jobs.length < view.jobs.length);
  assert.match(body.next_step, /since: \d+/);
});

test("sweepResultsStructured returns schema-valid structuredContent under a tight cap", () => {
  const view = fakeSweepView(5);
  const out = sweepResultsStructured(view, {
    since: 2,
    next_step: "Still reading.",
    max_bytes: 8_000,
  });
  assert.ok("structuredContent" in out);
  const body = out.structuredContent as Record<string, unknown>;
  assert.equal(body.id, view.id);
  assert.equal(body.status, view.status);
  assert.ok(Array.isArray(body.jobs));
  assert.equal(typeof body.next_cursor, "number");
  assert.ok(body.meta && typeof body.meta === "object");
  assert.equal(typeof body.next_step, "string");
});
