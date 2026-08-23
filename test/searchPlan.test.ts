import test from "node:test";
import assert from "node:assert/strict";

import { buildSearchPlan, googleTimeParam } from "../src/core/searchPlan.js";

test("the plan reproduces BJS's query shape: quoted title, site clause, remote", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], sources: ["greenhouse"] });
  assert.equal(plan.searches.length, 1);
  assert.equal(plan.searches[0].query, '"Product Manager" site:greenhouse.io remote');
});

test("excluding remote drops the literal remote term", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], remote: false, sources: ["greenhouse"] });
  assert.equal(plan.searches[0].query, '"Product Manager" site:greenhouse.io');
});

test("Lever keeps its -jobgether reposter exclusion", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], sources: ["lever"] });
  assert.match(plan.searches[0].query, /-jobgether$/);
});

test("platforms with an authoritative timestamp are run first", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  assert.equal(plan.searches[0].priority, 1);
  assert.equal(plan.searches[0].authoritative_timestamp, true);
  const priorities = plan.searches.map((s) => s.priority);
  assert.deepEqual(priorities, [...priorities].sort((a, b) => a - b));
});

test("generic career-page sweeps are run last", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  const careers = plan.searches.find((s) => s.source === "careers-pages");
  assert.equal(careers?.priority, 3);
});

test("aggregators stay out of the default plan", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  assert.equal(plan.searches.some((s) => s.source === "builtin"), false);
});

test("each role fans out across every source", () => {
  const plan = buildSearchPlan({ roles: ["A", "B"], sources: ["greenhouse", "lever"] });
  assert.equal(plan.searches.length, 4);
});

test("the google url carries the matching recency filter", () => {
  const plan = buildSearchPlan({ roles: ["PM"], sources: ["greenhouse"], freshness_hours: 24 });
  assert.match(plan.searches[0].google_url, /tbs=qdr:d$/);
});

test("googleTimeParam matches the site's own mapping", () => {
  assert.equal(googleTimeParam(1), "&tbs=qdr:h");
  assert.equal(googleTimeParam(24), "&tbs=qdr:d");
  assert.equal(googleTimeParam(48), "&tbs=qdr:h48");
  assert.equal(googleTimeParam(72), "&tbs=qdr:h72");
  assert.equal(googleTimeParam(24 * 7), "&tbs=qdr:w");
});

test("the plan tells the host to verify liveness and prefer the employer's ATS", () => {
  const plan = buildSearchPlan({ roles: ["PM"] });
  assert.equal(plan.instructions.verify_still_live, true);
  assert.equal(plan.instructions.prefer_employer_ats_over_repost, true);
  assert.equal(plan.instructions.ignore_aggregators, true);
  assert.match(plan.guidance.join(" "), /no longer accepting applications/i);
});
