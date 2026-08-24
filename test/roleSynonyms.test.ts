import { test } from "node:test";
import assert from "node:assert/strict";

import { adjacentRoles, baseTitle, widenRoles } from "../src/core/roleSynonyms.js";

test("strips seniority so titles collapse to their role", () => {
  assert.equal(baseTitle("Senior QA Engineer II"), "qa engineer");
  assert.equal(baseTitle("Staff Software Engineer"), "software engineer");
  assert.equal(baseTitle("Director of Product"), "product");
});

test("QA reaches the titles that actually cost matches", () => {
  const adjacent = adjacentRoles(["QA"]);
  // The specific miss that prompted this: a QA search that never looks for SDET
  // or Software Engineer in Test.
  assert.ok(adjacent.includes("Software Engineer in Test"));
  assert.ok(adjacent.includes("SDET"));
  assert.ok(adjacent.includes("Test Engineer"));
  assert.ok(adjacent.includes("Quality Engineer"));
});

test("every seniority phrasing of one role reaches the same group", () => {
  for (const role of ["QA", "Senior QA Engineer", "Staff SDET", "QA Automation Engineer"]) {
    assert.ok(
      adjacentRoles([role]).includes("Test Engineer"),
      `${role} should reach Test Engineer`,
    );
  }
});

test("does not suggest back what was already asked for", () => {
  assert.ok(!adjacentRoles(["SDET"]).includes("SDET"));
  assert.ok(!adjacentRoles(["Senior QA Engineer"]).some((r) => baseTitle(r) === "qa engineer"));
});

test("triggers match whole words, not substrings", () => {
  // "ml" must not fire on "html", "pm" must not fire on "campaign".
  assert.deepEqual(adjacentRoles(["HTML Developer"]).includes("Machine Learning Engineer"), false);
  assert.deepEqual(adjacentRoles(["Campaign Coordinator"]), []);
});

test("an unrecognised role gets no help rather than an error", () => {
  assert.deepEqual(adjacentRoles(["Underwater Basket Weaver"]), []);
  assert.deepEqual(adjacentRoles([]), []);
});

test("widenRoles keeps the asked-for titles first and deduplicates", () => {
  const widened = widenRoles(["QA Engineer", "qa engineer"]);
  assert.equal(widened[0], "QA Engineer");
  const bases = widened.map(baseTitle);
  assert.equal(new Set(bases).size, bases.length, "no duplicate roles after widening");
});
