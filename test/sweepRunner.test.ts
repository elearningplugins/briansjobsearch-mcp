import test from "node:test";
import assert from "node:assert/strict";

import { sweepInputFromFindJobs } from "../src/core/sweepRunner.js";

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
