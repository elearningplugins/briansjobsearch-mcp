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
  const runner = createSweepRunner({ roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: true });
  const result = await runner({
    onJob: () => {},
    onProgress: () => {},
    signal: undefined,
  });
  assert.equal(typeof result.boards_read, "number");
  assert.equal(typeof result.slice_total, "number");
});
