import test from "node:test";
import assert from "node:assert/strict";

import { normalizeUrl, normalizeRoles } from "../src/core/normalize.js";

test("normalizeRoles trims and drops blank strings", () => {
  assert.deepEqual(normalizeRoles([" QA ", "", "  ", "Engineer"]), ["QA", "Engineer"]);
  assert.deepEqual(normalizeRoles(undefined), []);
});

test("the board token's case does not make one posting into two", () => {
  // The catalog holds a board in whatever case its source recorded, and 528
  // SmartRecruiters boards appear as both "Miratech1" and "miratech1". Both
  // fetch, so both are read, and one posting came back twice — five Miratech
  // roles became ten rows in a real report.
  const upper = "https://jobs.smartrecruiters.com/Miratech1/744000145498009";
  const lower = "https://jobs.smartrecruiters.com/miratech1/744000145498009";
  assert.equal(normalizeUrl(upper), normalizeUrl(lower));
});

test("a posting id keeps its case, because it may be meaningful", () => {
  // Only the first segment is lowered. Lowering the whole path would risk
  // collapsing two genuinely different postings whose ids differ in case.
  assert.ok(normalizeUrl("https://job-boards.greenhouse.io/acme/jobs/ABC123").endsWith("ABC123"));
  assert.notEqual(
    normalizeUrl("https://jobs.ashbyhq.com/acme/AbC"),
    normalizeUrl("https://jobs.ashbyhq.com/acme/abc"),
  );
});
