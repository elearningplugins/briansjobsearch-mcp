import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import fc from "fast-check";

import { tokenCandidates, resolveBoards, probeCandidates } from "../src/core/resolveBoard.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { stubEmbraceZoho } from "./helpers/zohoEmbraceStub.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

// expand_boards reads a whole board, but only once it knows the token — and
// tokens come from search results. A company whose indexed postings do not match
// your query is invisible, and so is everything on its board. Alteva RCM showed
// it: 39 postings, almost all medical coding, so no QA search ever surfaced the
// company while two QA roles sat there.

test("a division name runs together, which is how the token is usually registered", () => {
  // "Alteva RCM" is served at "altevarcm"; "alteva" 404s.
  const candidates = tokenCandidates("Alteva RCM");
  assert.ok(candidates.includes("altevarcm"), `missing altevarcm: ${candidates.join(", ")}`);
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
  assert.ok(candidates.includes("machinifyinc"), `missing machinifyinc: ${candidates.join(", ")}`);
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
  stubEmbraceZoho();
  assert.ok(
    tokenCandidates("Embrace Software Inc.").includes("embracesoftwareinc"),
    "joined+inc form should be among candidates",
  );
  const resolved = await resolveBoards(["Embrace Software Inc."], ["zoho"]);
  assert.equal(resolved.unresolved.length, 0, `unresolved=${resolved.unresolved.join(", ")}`);
  assert.equal(resolved.boards[0]?.source, "zoho");
  assert.equal(resolved.boards[0]?.token, "embracesoftwareinc");
  assert.ok((resolved.boards[0]?.postings ?? 0) >= 20);

  const expanded = await expandBoards({
    companies: ["Embrace Software Inc."],
    roles: ["QA Automation Engineer"],
    freshness_hours: 24 * 14,
    defer_salary: true,
  });
  // Default probe order still reaches Zoho after GH/Lever/Ashby/Bamboo miss.
  assert.ok(
    expanded.jobs.some((j) => /senior qa automation/i.test(j.title)),
    `expected Senior QA from companies resolve, got ${expanded.jobs.map((j) => j.title).join(", ") || "(none)"}`,
  );
});

// ---------------------------------------------------------------------------
// Catalog-first probe order (#8)
// ---------------------------------------------------------------------------

const CATALOG: CatalogRow[] = [
  {
    source: "ashby",
    token: "second-nature",
    name: "Second Nature",
    industry: "computer software",
    country: "united states",
  },
  { source: "greenhouse", token: "embrace", name: "Embrace", industry: "internet", country: "united states" },
  { source: "smartrecruiters", token: "bigco", name: "BigCo", industry: "internet", country: "united states" },
];

test("a catalogued company is probed at its known board first", () => {
  const candidates = probeCandidates("Second Nature", ["greenhouse", "lever", "ashby"], CATALOG);
  assert.deepEqual(candidates[0], { source: "ashby", token: "second-nature" });
});

test("the catalog only reorders the probes — every guess is still tried after it", () => {
  const blind = probeCandidates("Second Nature", ["greenhouse", "lever", "ashby"], []);
  const guided = probeCandidates("Second Nature", ["greenhouse", "lever", "ashby"], CATALOG);
  // Not necessarily longer: "second-nature" is also one of the blind token
  // guesses, so the catalog hit dedupes against it. What must hold is that the
  // certain probe is first and nothing was taken away.
  assert.deepEqual(guided[0], { source: "ashby", token: "second-nature" });
  assert.ok(guided.length >= blind.length);
  for (const guess of blind) {
    assert.ok(
      guided.some((c) => c.source === guess.source && c.token === guess.token),
      "a catalog hit must never remove a fallback guess",
    );
  }
});

test("a catalogued board on a platform that cannot be probed is not offered as one", () => {
  // SmartRecruiters has no name probe; pretending otherwise would resolve a
  // company to a board nothing had confirmed exists.
  const candidates = probeCandidates("BigCo", ["greenhouse", "lever", "ashby"], CATALOG);
  // "bigco" is still a blind token guess on the probeable platforms; what must
  // not appear is the catalogued SmartRecruiters board itself.
  assert.equal(
    candidates.some((c) => String(c.source) === "smartrecruiters"),
    false,
  );
});

test("an uncatalogued company probes exactly as it did before", () => {
  assert.deepEqual(
    probeCandidates("Alteva RCM", ["greenhouse", "lever", "ashby"], CATALOG),
    probeCandidates("Alteva RCM", ["greenhouse", "lever", "ashby"], []),
  );
});

test("probe candidates never repeat a source and token pair", () => {
  const seen = new Set<string>();
  for (const c of probeCandidates("Embrace", ["greenhouse", "lever", "ashby"], CATALOG)) {
    const key = `${c.source}:${c.token}`;
    assert.equal(seen.has(key), false, `duplicate probe ${key}`);
    seen.add(key);
  }
});

test("property: probe candidates are always a subset of token candidates × sources, plus catalog hits", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 20 }), (company) => {
      const sources = ["greenhouse", "lever", "ashby"] as const;
      const tokens = new Set(tokenCandidates(company));
      for (const c of probeCandidates(company, [...sources], CATALOG)) {
        const fromCatalog = CATALOG.some((r) => r.source === c.source && r.token === c.token);
        assert.ok(fromCatalog || tokens.has(c.token), "a probe must come from the catalog or the token guesses");
        assert.ok((sources as readonly string[]).includes(c.source));
      }
    }),
  );
});
