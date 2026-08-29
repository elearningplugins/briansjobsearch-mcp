import test from "node:test";
import assert from "node:assert/strict";

import { runPlanSearch, searchRolesForFullSweep } from "../src/core/planSearchRun.js";
import { buildSearchPlan } from "../src/core/searchPlan.js";
import { resetSweeps } from "../src/core/sweepJobs.js";

test.afterEach(() => {
  resetSweeps();
});

test("runPlanSearch starts a full sweep by default", () => {
  const result = runPlanSearch(
    { roles: ["QA Engineer"], freshness_hours: 168 },
    { startFullSweep: () => ({ id: "abc12345", status: "running" }) },
  );
  assert.equal(result.full_sweep, true);
  assert.equal(result.sweep_id, "abc12345");
  assert.equal(result.sweep_status, "running");
  assert.match(result.next_step.first, /abc12345/);
  assert.ok(result.guidance[0]!.includes("abc12345"));
});

test("runPlanSearch with full_sweep false returns a plan only", () => {
  const result = runPlanSearch({ roles: ["QA Engineer"], full_sweep: false });
  assert.equal(result.full_sweep, false);
  assert.equal(result.sweep_id, undefined);
});

test("full sweep widens search roles with adjacent titles", () => {
  const roles = searchRolesForFullSweep(["QA"]);
  assert.ok(roles.includes("QA"));
  assert.ok(roles.includes("Software Engineer in Test"));
  const plan = buildSearchPlan({ roles: searchRolesForFullSweep(["QA"]) });
  const queries = plan.searches.map((s) => `${s.query} ${s.site_query}`).join(" ");
  assert.match(queries, /Software Engineer in Test/i);
});
