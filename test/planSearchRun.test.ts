import test from "node:test";
import assert from "node:assert/strict";

import { runPlanSearch, searchRolesForFullSweep, planSearchFullSweep } from "../src/core/planSearchRun.js";
import { buildSearchPlan } from "../src/core/searchPlan.js";
import { resetSweeps } from "../src/core/sweepJobs.js";

test.afterEach(() => {
  resetSweeps();
});

test("runPlanSearch starts a full sweep when asked", () => {
  const result = runPlanSearch(
    { roles: ["QA Engineer"], freshness_hours: 168, full_sweep: true },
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
  assert.ok(roles.includes("Test Engineer"));
  assert.ok(roles.includes("Quality Engineer"));
  const plan = buildSearchPlan({ roles: searchRolesForFullSweep(["QA"]) });
  const queries = plan.searches.map((s) => `${s.query} ${s.site_query}`).join(" ");
  assert.match(queries, /Software Engineer in Test/i);
  assert.match(queries, /Test Engineer/i);
});

test("use_catalog false returns a search-only plan with no sweep", () => {
  let started = 0;
  const result = runPlanSearch(
    { roles: ["QA Engineer"], use_catalog: false },
    {
      startFullSweep: () => {
        started++;
        return { id: "nope", status: "running" };
      },
    },
  );
  assert.equal(planSearchFullSweep({ roles: ["QA"], use_catalog: false }), false);
  assert.equal(result.full_sweep, false);
  assert.equal(result.sweep_id, undefined);
  assert.equal(started, 0);
});

test("runPlanSearch documents what the background sweep honors", () => {
  const result = runPlanSearch(
    { roles: ["QA"], freshness_hours: 24, keywords: ["playwright"], location: "Chicago", full_sweep: true },
    { startFullSweep: () => ({ id: "sweep1", status: "running" }) },
  );
  assert.ok(result.sweep_filter_contract);
  assert.ok(result.sweep_filter_contract!.applies.roles.includes("Test Engineer"));
  assert.deepEqual(result.sweep_filter_contract!.not_applied.sort(), ["keywords"]);
  assert.equal(result.sweep_filter_contract!.applies.location, "Chicago");
  assert.ok(result.guidance.some((g) => /widened broadly/i.test(g)));
});

test("runPlanSearch with blank roles does not start a sweep", () => {
  let started = 0;
  const result = runPlanSearch(
    { roles: [" "], full_sweep: true },
    {
      startFullSweep: () => {
        started++;
        return { id: "nope", status: "running" };
      },
    },
  );
  assert.equal(result.full_sweep, false);
  assert.equal(started, 0);
  assert.match(result.guidance[0]!, /no roles were provided/i);
});

test("runPlanSearch reports when the concurrency cap rejects a new sweep", () => {
  const result = runPlanSearch(
    { roles: ["QA"], full_sweep: true },
    {
      startFullSweep: () => ({
        id: "",
        status: "rejected",
        rejection_reason: "Too many sweeps running.",
        active_sweeps: ["abc", "def"],
      }),
    },
  );
  assert.equal(result.full_sweep, false);
  assert.equal(result.sweep_status, "rejected");
  assert.equal(result.sweep_rejection_reason, "Too many sweeps running.");
  assert.deepEqual(result.active_sweeps, ["abc", "def"]);
});
