import { test } from "node:test";
import assert from "node:assert/strict";

import { buildSearchPlan } from "../src/core/searchPlan.js";
import { titleMatches } from "../src/core/expandBoards.js";
import { widenRoles } from "../src/core/roleSynonyms.js";

test("the plan names expand_boards as the next step, in the payload", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"], freshness_hours: 168 });
  // Guidance at the top of a session gets crowded out; this arrives with the
  // searches, at the moment the decision is made.
  assert.equal(plan.next_step.tool, "expand_boards");
  assert.match(plan.next_step.then, /verify_jobs/);
  assert.match(plan.next_step.then, /render_report/);
});

test("the plan suggests adjacent roles to search", () => {
  const plan = buildSearchPlan({ roles: ["QA"] });
  assert.ok(plan.suggested_adjacent_roles.includes("Software Engineer in Test"));
});

test("guidance tells the caller not to skip expand_boards", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"] });
  assert.ok(
    plan.guidance.some((line) => line.includes("expand_boards") && line.includes("not optional")),
    "guidance should say expand_boards is not optional",
  );
});

test("guidance tells the caller to expand Zoho portals like other boards", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"] });
  assert.ok(
    plan.guidance.some((line) => /zohorecruit\.com/i.test(line) && /expand_boards/i.test(line)),
    "guidance should mention expanding *.zohorecruit.com via expand_boards",
  );
  assert.match(plan.next_step.why, /zohorecruit\.com/i);
});

test("widened titles match the posting a narrow QA search missed", () => {
  // The real case: Sauce Labs' "Playwright Specialist Sales Engineer /
  // Professional Services Consultant" is invisible to the five canonical QA
  // titles. Widening reaches it through the solutions/services group.
  const widened = widenRoles(["QA", "Sales Engineer"]);
  assert.ok(titleMatches("Playwright Specialist Sales Engineer / Professional Services Consultant", widened));
});

test("widening finds Software Engineer in Test where the literal QA terms do not", () => {
  const title = "Senior Software Engineer in Test";
  assert.equal(titleMatches(title, ["QA Engineer"]), false);
  assert.equal(titleMatches(title, widenRoles(["QA Engineer"])), true);
});

test("an empty role list still matches everything", () => {
  assert.equal(titleMatches("Anything At All", widenRoles([])), true);
});

// --- Board-discovery sweeps -------------------------------------------------
// Board discovery and job discovery are different problems. An exact phrase can
// only find boards whose titles contain that phrase: "Software Engineer in
// Test" cannot match Keeper Security's "Software Development Engineer in Test",
// and no QA phrase matches Sauce Labs' "Playwright Specialist Sales Engineer".
// One bare sweep reaches all of them, and one hit per board is all that is
// needed, because expand_boards reads the rest.

test("the plan opens with broad board-discovery sweeps", () => {
  const plan = buildSearchPlan({ roles: ["Senior QA Engineer"], freshness_hours: 168 });
  const sweeps = plan.board_discovery;
  assert.ok(sweeps.length > 0, "expected board-discovery sweeps");
  assert.ok(
    sweeps.every((s) => s.priority === 0),
    "sweeps run before the precise searches",
  );
  assert.ok(sweeps.length > 20, "sweeps should cover every platform, not only the boardable three");
});

test("sweeps use a bare term, never the quoted title", () => {
  const plan = buildSearchPlan({ roles: ["Senior QA Engineer"], location: "United States" });
  for (const sweep of plan.board_discovery) {
    assert.ok(!sweep.query.includes('"'), `sweep should not quote: ${sweep.query}`);
    assert.match(sweep.query, /\bqa\b/);
  }
});

test("a capitalised acronym wins the sweep term", () => {
  const plan = buildSearchPlan({ roles: ["Senior QA Automation Engineer"] });
  assert.match(plan.board_discovery[0].query, /^qa\b/);
});

test("stopwords never become the sweep term", () => {
  // "Software Engineer in Test" must sweep on "test", not on "in".
  const plan = buildSearchPlan({ roles: ["Software Engineer in Test"] });
  for (const sweep of plan.board_discovery) {
    assert.ok(!/^in\b/.test(sweep.query), `stopword became the sweep term: ${sweep.query}`);
    assert.match(sweep.query, /^test\b/);
  }
});

test("sweeps cover every default platform, not just the boardable three", () => {
  const plan = buildSearchPlan({ roles: ["QA"] });
  const sources = new Set(plan.board_discovery.map((s) => s.source));
  // A bare term is the only way to reach a posting whose title shares no word
  // with the role asked for, and that is true on every platform.
  for (const slug of ["greenhouse", "lever", "ashby", "workday", "icims", "rippling"]) {
    assert.ok(sources.has(slug), `no board-discovery sweep for ${slug}`);
  }
  assert.ok(sources.size > 20, `expected a sweep per platform, got ${sources.size}`);
});

test("board-publishing platforms sweep first", () => {
  // One hit on Greenhouse is worth a whole board; one hit on Workday is worth
  // one posting.
  const plan = buildSearchPlan({ roles: ["QA"] });
  const first = plan.board_discovery
    .slice(0, 3)
    .map((s) => s.source)
    .sort();
  assert.deepEqual(first, ["ashby", "greenhouse", "lever"]);
  const flags = plan.board_discovery.map((s) => Number(s.authoritative_timestamp));
  assert.deepEqual(
    flags,
    [...flags].sort((a, b) => b - a),
    "timestamped platforms must come first",
  );
});

test("aggregators never get a sweep", () => {
  const plan = buildSearchPlan({ roles: ["QA"] });
  const sources = new Set(plan.board_discovery.map((s) => s.source));
  for (const slug of ["builtin", "glassdoor", "nvoids"]) {
    assert.ok(!sources.has(slug), `${slug} is an aggregator and must not be swept`);
  }
});

test("titles that collapse to the same term do not sweep twice", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer", "Senior QA Automation Engineer", "QA Analyst"] });
  const queries = plan.board_discovery.map((s) => `${s.source}:${s.query}`);
  assert.equal(new Set(queries).size, queries.length, "duplicate sweeps");
});
