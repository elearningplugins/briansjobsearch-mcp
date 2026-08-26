import test from "node:test";
import assert from "node:assert/strict";

import { tokenCandidates, resolveBoards } from "../src/core/resolveBoard.js";
import { expandBoards } from "../src/core/expandBoards.js";

// expand_boards reads a whole board, but only once it knows the token — and
// tokens come from search results. A company whose indexed postings do not match
// your query is invisible, and so is everything on its board. Alteva RCM showed
// it: 39 postings, almost all medical coding, so no QA search ever surfaced the
// company while two QA roles sat there.

test("a division name runs together, which is how the token is usually registered", () => {
  // "Alteva RCM" is served at "altevarcm"; "alteva" 404s.
  const candidates = tokenCandidates("Alteva RCM");
  assert.ok(candidates.includes("altevarcm"), `missing altevarcm: ${candidates}`);
  assert.ok(candidates.indexOf("altevarcm") < candidates.indexOf("alteva"), "run-together form should be tried first");
});

test("legal suffixes are dropped, and the stripped form is preferred", () => {
  const candidates = tokenCandidates("Sauce Labs Inc.");
  assert.ok(candidates.includes("saucelabs"));
  assert.ok(tokenCandidates("Novara LLC").includes("novara"));
  // "saucelabsinc" is still offered, because some boards add a suffix back to
  // claim a name already taken — but only after the stripped form is tried.
  assert.ok(candidates.indexOf("saucelabs") < candidates.indexOf("saucelabsinc"));
});

test("hyphenated and single-word forms are both offered", () => {
  const candidates = tokenCandidates("Blue Coding");
  assert.ok(candidates.includes("bluecoding"));
  assert.ok(candidates.includes("blue-coding"));
});

test("suffixes are tried in both directions", () => {
  // Stripping alone found Alteva RCM at "altevarcm" and missed Machinify, whose
  // board is "machinifyinc" because "machinify" was already taken.
  const candidates = tokenCandidates("Machinify");
  assert.ok(candidates.includes("machinify"));
  assert.ok(candidates.includes("machinifyinc"), `missing machinifyinc: ${candidates}`);
  assert.ok(candidates.indexOf("machinify") < candidates.indexOf("machinifyinc"), "bare name first");
});

test("a one-word company still tries itself first", () => {
  assert.equal(tokenCandidates("Tailscale")[0], "tailscale");
});

test("punctuation and case do not leak into a token", () => {
  for (const t of tokenCandidates("Goods & Services, Inc.")) {
    assert.match(t, /^[a-z0-9-]+$/, `token not slug-safe: ${t}`);
  }
});

test("an empty or meaningless name yields nothing to probe", () => {
  assert.deepEqual(tokenCandidates(""), []);
  assert.deepEqual(tokenCandidates("   "), []);
  assert.deepEqual(tokenCandidates("!!!"), []);
});

test("a company that is only a legal suffix still yields something", () => {
  // Stripping every word would otherwise leave nothing to try.
  assert.ok(tokenCandidates("The Co").length > 0);
});

test("Embrace Software resolves on Zoho Recruit via the Careers portal", async () => {
  assert.ok(
    tokenCandidates("Embrace Software Inc.").includes("embracesoftwareinc"),
    "joined+inc form should be among candidates",
  );
  const resolved = await resolveBoards(["Embrace Software Inc."], ["zoho"]);
  assert.equal(resolved.unresolved.length, 0, `unresolved=${resolved.unresolved}`);
  assert.equal(resolved.boards[0]?.source, "zoho");
  assert.equal(resolved.boards[0]?.token, "embracesoftwareinc");
  assert.ok((resolved.boards[0]?.postings ?? 0) >= 20);

  const expanded = await expandBoards({
    companies: ["Embrace Software Inc."],
    roles: ["QA Automation Engineer"],
    freshness_hours: 24 * 14,
    include_salary: false,
  });
  // Default probe order still reaches Zoho after GH/Lever/Ashby/Bamboo miss.
  assert.ok(
    expanded.jobs.some((j) => /senior qa automation/i.test(j.title)),
    `expected Senior QA from companies resolve, got ${expanded.jobs.map((j) => j.title).join(", ") || "(none)"}`,
  );
});
