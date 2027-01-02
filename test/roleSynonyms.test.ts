import { test } from "node:test";
import assert from "node:assert/strict";
import { titleMatches } from "../src/core/expandBoards.js";

import { adjacentRoles, baseTitle, widenRoles, roleFamily } from "../src/core/roleSynonyms.js";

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
    assert.ok(adjacentRoles([role]).includes("Test Engineer"), `${role} should reach Test Engineer`);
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
  const keys = widened.map((role) => role.toLowerCase());
  assert.equal(new Set(keys).size, keys.length, "no duplicate roles after widening");
  // Leadership words tell titles apart, so "QA Lead" and "Head of QA" both stay though their base titles are the same.
  assert.equal(baseTitle("QA Lead"), baseTitle("Head of QA"));
  assert.ok(widened.includes("QA Lead") && widened.includes("Head of QA"));
});

test("every title a group can emit widens when asked back", () => {
  // The tables were asymmetric: "Backend Engineer" was a *title* of the
  // software group but not a *trigger* for it, so plan_search recommended it
  // and searching that recommendation widened to nothing. Twenty of the
  // ninety-two emittable titles were orphaned this way. Since expand_boards
  // filters postings by the widened set, an orphan quietly discards a board
  // full of neighbours.
  const seeds = [
    "QA Engineer",
    "Product Manager",
    "Software Engineer",
    "DevOps Engineer",
    "Data Engineer",
    "UX Designer",
    "Sales Engineer",
    "Security Engineer",
    "Program Manager",
    "Business Analyst",
    "Technical Writer",
    "Recruiter",
    "Account Executive",
    "Marketing Manager",
    "Staff Accountant",
    "Network Engineer",
    "Registered Nurse",
    "Mechanical Engineer",
    "Field Service Technician",
    "Paralegal",
    "HR Generalist",
    "Supply Chain Manager",
    "Instructional Designer",
    "Executive Assistant",
    "Engineering Manager",
  ];
  const emitted = new Set<string>();
  for (const seed of seeds) for (const title of widenRoles([seed])) emitted.add(title);

  const orphans = [...emitted].filter((title) => widenRoles([title]).length <= 1);
  assert.deepEqual(orphans, [], `titles that widen to nothing: ${orphans.join(", ")}`);
});

test("a bare 'developer' or 'designer' does not drag another discipline into software or product design", () => {
  // Both fired before: a Curriculum Developer widened into Backend Engineer,
  // and an Instructional Designer into Product Designer.
  const curriculum = widenRoles(["Curriculum Developer"]);
  assert.ok(!curriculum.includes("Backend Engineer"), "curriculum work is not software");
  assert.ok(curriculum.includes("Instructional Designer"), "but it has a family of its own");

  const instructional = widenRoles(["Instructional Designer"]);
  assert.ok(!instructional.includes("Product Designer"), "instructional design is not product design");
  assert.ok(instructional.includes("Curriculum Developer"));

  // A Sales Engineer is presales, and must not widen into quota-carrying sales.
  assert.ok(!widenRoles(["Sales Engineer"]).includes("Account Executive"));
  // A Pharmacy Technician is clinical, not a field-service trade.
  assert.ok(!widenRoles(["Pharmacy Technician"]).includes("HVAC Technician"));
});

test("disciplines outside software have families too", () => {
  // A role with no family matches only its own exact phrase. A survey of 52
  // common titles found 39 in that state, almost all non-engineering.
  const cases: Array<[string, string]> = [
    ["Account Executive", "Sales Development Representative"],
    ["Financial Analyst", "Controller"],
    ["Registered Nurse", "Nurse Practitioner"],
    ["Network Engineer", "Systems Administrator"],
    ["Mechanical Engineer", "Manufacturing Engineer"],
    ["Paralegal", "Legal Assistant"],
    ["HR Generalist", "People Operations Manager"],
    ["Supply Chain Manager", "Logistics Coordinator"],
    ["Growth Marketing Manager", "Demand Generation Manager"],
    ["Executive Assistant", "Office Manager"],
    ["Engineering Manager", "Director of Engineering"],
    ["iOS Engineer", "Android Engineer"],
  ];
  for (const [asked, expected] of cases) {
    assert.ok(widenRoles([asked]).includes(expected), `${asked} should reach ${expected}`);
  }
});

test("widening an already-widened QA list a second time stays inside the QA family", () => {
  // Two passes used to carry a QA search into general software engineering through "Software Engineer in Test"; the software group now leaves tester titles to the quality group.
  const once = widenRoles(["QA Engineer", "Test Engineer", "SDET"]);
  const twice = widenRoles(once);
  for (const title of ["Software Engineer", "Site Reliability Engineer", "Platform Engineer"]) {
    assert.equal(once.includes(title), false, `once: ${title}`);
    assert.equal(twice.includes(title), false, `twice: ${title}`);
  }
});

test("a role belongs to a family, named by the first trigger of its group", () => {
  // A stable key, so what a board matched last week still means something now.
  assert.equal(roleFamily("QA Engineer"), "qa");
  assert.equal(roleFamily("Senior SDET"), "qa");
  assert.equal(roleFamily("Software Engineer in Test"), "qa");
  assert.equal(roleFamily("Product Manager"), roleFamily("Product Owner"));
});

test("a role in no group has no family, and is not forced into one", () => {
  // A family nobody recognises would order a sweep by nonsense.
  assert.equal(roleFamily("Underwater Basket Weaver"), null);
  assert.equal(roleFamily(""), null);
  assert.equal(roleFamily("   "), null);
});

test("seniority does not change which family a role is in", () => {
  assert.equal(roleFamily("Staff QA Engineer"), roleFamily("Junior QA Engineer"));
});

/**
 * Widening was one decision for two different questions. "Quality Assurance
 * Engineer" is the same job as "QA Engineer"; "Mechanical Test Engineer" is a
 * hardware role reached only because a title matches when all its words appear.
 * Measured on Greenhouse over 30 days: literal 104 postings, broad 675, and a
 * visible share of the difference was manufacturing and hardware test.
 */
test("near widening keeps the same job and drops the generic two-word titles", () => {
  const near = widenRoles(["QA Engineer"], "near");
  assert.ok(near.includes("Quality Assurance Engineer"), "the same job, spelled out");
  assert.ok(near.includes("SDET"));
  assert.ok(near.includes("Software Engineer in Test"));
  for (const generic of ["Test Engineer", "Quality Engineer", "Automation Engineer", "Release Engineer"]) {
    assert.ok(!near.includes(generic), `${generic} reaches outside software and is broad-only`);
  }
});

test("broad widening is the default and still reaches the generic titles", () => {
  const broad = widenRoles(["QA Engineer"], "broad");
  assert.deepEqual(widenRoles(["QA Engineer"]), broad, "the default is unchanged");
  for (const generic of ["Test Engineer", "Quality Engineer", "Automation Engineer"]) {
    assert.ok(broad.includes(generic));
  }
  assert.ok(broad.length > widenRoles(["QA Engineer"], "near").length);
});

test("the breadth choice is what decides whether a hardware role matches", () => {
  const near = widenRoles(["QA Engineer"], "near");
  const broad = widenRoles(["QA Engineer"], "broad");
  for (const hardware of ["Mechanical Test Engineer", "HiL Test Engineer - Automotive", "Design Quality Engineer"]) {
    assert.equal(titleMatches(hardware, near), false, `${hardware} is not a QA software role`);
    assert.equal(titleMatches(hardware, broad), true, "but broad still finds it, deliberately");
  }
  // The near set must not have become so narrow that it misses the real thing.
  assert.equal(titleMatches("Senior Quality Assurance Engineer", near), true);
});

/** End-to-end test 2026-12-24, bug 3: "clinical research" widened to nurses and therapists, and "procurement" to warehouse staff. */
test("widening stays within the kind of work searched for", () => {
  const research = adjacentRoles(["clinical research"]).map((t) => t.toLowerCase());
  for (const title of ["registered nurse", "physical therapist", "occupational therapist", "medical assistant"]) {
    assert.ok(!research.includes(title), `clinical research must not add ${title}`);
  }
  assert.ok(research.includes("clinical trial manager"), research.join(", "));

  const nursing = adjacentRoles(["registered nurse"]).map((t) => t.toLowerCase());
  assert.ok(nursing.includes("licensed practical nurse"));
  assert.ok(!nursing.includes("clinical research coordinator"));

  for (const office of ["procurement", "supply chain analyst", "buyer", "purchasing manager"]) {
    const widened = adjacentRoles([office]).map((t) => t.toLowerCase());
    assert.ok(
      !widened.some((t) => t.startsWith("warehouse")),
      `${office} must not add warehouse jobs: ${widened.join(", ")}`,
    );
  }
  assert.ok(
    adjacentRoles(["procurement"])
      .map((t) => t.toLowerCase())
      .includes("buyer"),
  );

  const warehouse = adjacentRoles(["warehouse associate"]).map((t) => t.toLowerCase());
  assert.ok(warehouse.includes("material handler"), warehouse.join(", "));
  assert.ok(!warehouse.includes("supply chain analyst"));
});
