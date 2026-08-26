import test from "node:test";
import assert from "node:assert/strict";

import { roleSlug, locationSlug, browseUrls, postingsInPage, slugMatchesRole } from "../src/core/wellfound.js";

// Wellfound has no per-company board API, and /company/<name> answers 403 to
// anything that is not a browser — so the "stale hit points at a board" trick
// that makes Greenhouse, Lever and Ashby work has nothing to grip. Its /role/
// browse pages do serve, and robots.txt does not disallow them.

test("seniority is stripped from a role slug", () => {
  // "senior-qa-engineer" is not a browse page; "qa-engineer" is.
  assert.equal(roleSlug("Senior QA Engineer"), "qa-engineer");
  assert.equal(roleSlug("Staff QA Automation Engineer"), "qa-automation-engineer");
  assert.equal(roleSlug("QA Engineer II"), "qa-engineer");
});

test("locations become kebab-case", () => {
  assert.equal(locationSlug("United States"), "united-states");
  assert.equal(locationSlug("New York, NY"), "new-york-ny");
});

test("both the remote and located lists are read", () => {
  const urls = browseUrls(["QA Engineer"], "United States");
  assert.deepEqual(urls, [
    "https://wellfound.com/role/r/qa-engineer",
    "https://wellfound.com/role/l/qa-engineer/united-states",
  ]);
});

test("without a location only the remote list is read", () => {
  assert.deepEqual(browseUrls(["QA Engineer"]), ["https://wellfound.com/role/r/qa-engineer"]);
});

test("the page fetch count is capped however many roles are asked for", () => {
  const many = Array.from({ length: 40 }, (_, i) => `Role ${i} Engineer`);
  assert.ok(browseUrls(many, "United States").length <= 12);
});

test("postings are pulled out of a browse page and deduplicated", () => {
  const html = `
    <a href="/jobs/4627136-senior-qa-engineer">x</a>
    <a href="/jobs/4627136-senior-qa-engineer">dup</a>
    <a href="/jobs/4612870-senior-qa-engineer">y</a>
    <a href="/company/hometeams">co</a>`;
  const found = postingsInPage(html);
  assert.equal(found.length, 2);
  assert.equal(found[0].url, "https://wellfound.com/jobs/4627136-senior-qa-engineer");
  assert.equal(found[0].slug, "senior-qa-engineer");
});

test("an unrecognised role slug cannot smuggle in a generic list", () => {
  // /role/r/nonsense-role-xyz does not 404 — it serves 200 with 51 unrelated
  // jobs. Without this check a typo returns a page of noise that looks like
  // results.
  assert.equal(slugMatchesRole("senior-qa-engineer", ["QA Engineer"]), true);
  // A narrower title still counts: someone searching "QA Engineer" wants the
  // automation variant too.
  assert.equal(slugMatchesRole("qa-automation-engineer", ["QA Engineer"]), true);
  // These are what the generic fallback list is full of, and they must not pass.
  assert.equal(slugMatchesRole("android-developer", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("staff-offensive-security-engineer", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("senior-software-engineer-full-stack", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("web-engineer", ["QA Engineer"]), false);
});

test("the HomeTeams posting matches a senior QA search", () => {
  assert.equal(slugMatchesRole("senior-qa-engineer", ["Senior QA Engineer"]), true);
});

test("no roles means no filtering", () => {
  assert.equal(slugMatchesRole("anything-at-all", []), true);
});
