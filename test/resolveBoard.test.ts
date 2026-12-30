import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import fc from "fast-check";

import {
  tokenCandidates,
  resolveBoards,
  probeCandidates,
  confirmBoard,
  firstWordToken,
} from "../src/core/resolveBoard.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { stubEmbraceZoho } from "./helpers/zohoEmbraceStub.js";
import { readLearned, recordLearnedBoards } from "../src/core/learnedBoards.js";
import { urlOf } from "./helpers/urlOf.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

// A board is read only once its token is known: Alteva RCM's coding postings hid its QA roles from search.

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
  // "saucelabsinc" is still offered, since boards add a suffix back to claim a taken name, but only after "saucelabs".
  assert.ok(candidates.indexOf("saucelabs") < candidates.indexOf("saucelabsinc"));
});

test("hyphenated and single-word forms are both offered", () => {
  const candidates = tokenCandidates("Blue Coding");
  assert.ok(candidates.includes("bluecoding"));
  assert.ok(candidates.includes("blue-coding"));
});

test("suffixes are tried in both directions", () => {
  // Stripping alone missed Machinify, whose board is "machinifyinc" because "machinify" was taken.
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

// Catalog-first probe order (#8).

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
  assert.deepEqual(candidates[0], { source: "ashby", token: "second-nature", basis: "dataset", listed: true });
});

test("the catalog only reorders the probes — every guess is still tried after it", () => {
  const blind = probeCandidates("Second Nature", ["greenhouse", "lever", "ashby"], []);
  const guided = probeCandidates("Second Nature", ["greenhouse", "lever", "ashby"], CATALOG);
  // "second-nature" is also a blind guess and dedupes against the catalog hit; the catalog probe must come first.
  assert.deepEqual(guided[0], { source: "ashby", token: "second-nature", basis: "dataset", listed: true });
  assert.ok(guided.length >= blind.length);
  for (const guess of blind) {
    assert.ok(
      guided.some((c) => c.source === guess.source && c.token === guess.token),
      "a catalog hit must never remove a fallback guess",
    );
  }
});

test("a catalogued board on a platform that cannot be probed is not offered as one", () => {
  // SmartRecruiters has no name probe, so a catalogued board there could never be confirmed.
  const candidates = probeCandidates("BigCo", ["greenhouse", "lever", "ashby"], CATALOG);
  // "bigco" is still guessed on probeable platforms; the catalogued SmartRecruiters board must not appear.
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

// Identity (#88, #95): a board that exists is not yet the company's board.

/** Answers each URL from the table, and anything else with a 404, so no probe reaches the network. */
function stubBoards(routes: Record<string, () => Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const route = routes[urlOf(input)];
    return route ? route() : new Response("", { status: 404 });
  }) as typeof fetch;
}

const html = (body: string) => () => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
const json = (body: unknown) => () => Response.json(body);
const zohoPortal = (name: string) =>
  html(
    `<head><meta property="og:site_name" content="${name}"></head>` +
      '<input value="[{&#34;id&#34;:&#34;1&#34;,&#34;Posting_Title&#34;:&#34;QA&#34;}]" id="jobs">',
  );

test("a catalog row whose token is only the name's first word is weighed as the guess it came from", () => {
  const rows: CatalogRow[] = [
    { source: "zoho", token: "british", name: "British Business Bank", industry: "", country: "" },
    { source: "zoho", token: "bbb", name: "British Business Bank", industry: "", country: "" },
  ];
  const candidates = probeCandidates("British Business Bank", ["zoho"], rows);
  assert.equal(candidates.find((c) => c.token === "british")?.basis, "first word");
  assert.equal(candidates.find((c) => c.token === "bbb")?.basis, "catalog");
  const vouched = { ...rows[0], industry: "banking" };
  assert.equal(
    probeCandidates("British Business Bank", ["zoho"], [vouched])[0]?.basis,
    "dataset",
    "the dataset is no guess",
  );
});

test("a first word is marked as a guess, and a token that spells the whole name is not", () => {
  const candidates = probeCandidates("Alteva RCM", ["greenhouse"], []);
  assert.equal(candidates.find((c) => c.token === "altevarcm")?.basis, "whole name");
  assert.equal(candidates.find((c) => c.token === "alteva")?.basis, "first word");
  assert.equal(probeCandidates("Tailscale", ["greenhouse"], [])[0]?.basis, "whole name", "one word is the whole name");
});

test("a board's own name decides, and without one only the catalog or the whole name will do", () => {
  assert.equal(confirmBoard("Knight Frank", "Knight Frank MENA", "whole name"), "board name");
  assert.equal(confirmBoard("Amazon", "AudioTronix", "whole name"), null);
  assert.equal(confirmBoard("Amazon", "AudioTronix", "catalog"), null, "the board outranks a catalog row");
  assert.equal(confirmBoard("Afghanistan International Bank", "AIB", "catalog"), "catalog", "its own spelling");
  assert.equal(confirmBoard("Afghanistan International Bank", "AIB", "whole name"), null, "but never for a guess");
  assert.equal(confirmBoard("CredPal", "Crednet Technologies Limited", "dataset"), "catalog", "the dataset stands");
  assert.equal(confirmBoard("CredPal", "Crednet Technologies Limited", "catalog"), null);
  assert.equal(confirmBoard("Second Nature", "", "catalog"), "catalog");
  assert.equal(confirmBoard("Machinify", "", "whole name"), "whole name");
  assert.equal(confirmBoard("Hello Starling", "", "first word"), null);
});

test("a real portal that names a different company is turned away, and the name reports as unresolved", async () => {
  stubBoards({ "https://amazon.zohorecruit.com/jobs/Careers": zohoPortal("AudioTronix") });
  // An empty list, since the shipped one holds Amazon's real Workday board.
  const resolved = await resolveBoards(["Amazon"], ["zoho"], []);
  assert.deepEqual(resolved.boards, []);
  assert.deepEqual(resolved.unresolved, ["Amazon"]);
  assert.deepEqual(resolved.rejected, [{ source: "zoho", token: "amazon", company: "Amazon", name: "AudioTronix" }]);
});

test("an empty Greenhouse board is named by its own record, and a stranger's is turned away", async () => {
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/peak/jobs": json({ jobs: [] }),
    "https://boards-api.greenhouse.io/v1/boards/peak": json({ name: " Peak Physical Therapy - Upstream " }),
  });
  const resolved = await resolveBoards(["Peak PEO"], ["greenhouse"]);
  assert.deepEqual(resolved.unresolved, ["Peak PEO"]);
  assert.equal(resolved.rejected[0]?.name, "Peak Physical Therapy - Upstream");
});

test("Workable's account name is read from the probe itself", async () => {
  stubBoards({
    "https://apply.workable.com/api/v1/widget/accounts/city?details=true": json({ name: " city ", jobs: [] }),
  });
  const resolved = await resolveBoards(["City to Sea"], ["workable"]);
  assert.deepEqual(resolved.unresolved, ["City to Sea"]);
  assert.equal(resolved.rejected[0]?.name, "city");
});

test("a first-word guess stands when the board's own name agrees, and is remembered under that name", async () => {
  stubBoards({
    "https://api.lever.co/v0/postings/zzfixture?mode=json": json([{ text: "QA Engineer" }]),
    "https://jobs.lever.co/zzfixture": html("<html><head><title> Zzfixture &amp; Co </title></head>"),
  });
  const resolved = await resolveBoards(["Zzfixture Technologies"], ["lever"]);
  assert.deepEqual(resolved.unresolved, []);
  assert.deepEqual(resolved.boards, [
    {
      source: "lever",
      token: "zzfixture",
      company: "Zzfixture Technologies",
      name: "Zzfixture & Co",
      resolved_by: "board name",
      postings: 1,
    },
  ]);
  const learned = readLearned().find((b) => b.source === "lever" && b.token === "zzfixture");
  assert.equal(learned?.name, "Zzfixture & Co", "the board's name, never the one searched for");
});

test("a first-word guess on a board that names no one is turned away and never remembered", async () => {
  stubBoards({
    "https://api.ashbyhq.com/posting-api/job-board/zzfixtureaka": json({ jobs: [] }),
    "https://jobs.ashbyhq.com/zzfixtureaka": html("<html><title>Jobs</title></html>"),
  });
  const resolved = await resolveBoards(["Zzfixtureaka Case Management"], ["ashby"]);
  assert.deepEqual(resolved.unresolved, ["Zzfixtureaka Case Management"]);
  assert.deepEqual(resolved.rejected, [
    { source: "ashby", token: "zzfixtureaka", company: "Zzfixtureaka Case Management", name: "" },
  ]);
  assert.equal(
    readLearned().some((b) => b.token === "zzfixtureaka"),
    false,
  );
});

test("Ashby's organization name is read from its board page", async () => {
  stubBoards({
    "https://api.ashbyhq.com/posting-api/job-board/zzfixtureorg": json({ jobs: [] }),
    "https://jobs.ashbyhq.com/zzfixtureorg": html(
      '<script>window.__appData = {"organization":{"organizationId":"x","name":" Zzfixtureorg (fka \\"Old\\") "}};</script>',
    ),
  });
  const resolved = await resolveBoards(["Zzfixtureorg"], ["ashby"]);
  assert.equal(resolved.boards[0]?.name, 'Zzfixtureorg (fka "Old")');
  assert.equal(resolved.boards[0]?.resolved_by, "board name", "a parenthetical does not make it another company");
});

test("a token that spells the whole name still resolves when the board cannot say who it is", async () => {
  stubBoards({
    "https://zzfixturemachine.bamboohr.com/careers/list": json({ result: [] }),
    "https://zzfixturemachine.bamboohr.com/careers/company-info": () => new Response("", { status: 500 }),
  });
  const resolved = await resolveBoards(["Zzfixturemachine"], ["bamboohr"]);
  assert.equal(resolved.boards[0]?.resolved_by, "whole name");
  assert.equal(resolved.boards[0]?.name, "Zzfixturemachine");
});

test("BambooHR's company name is read from its company-info record", async () => {
  stubBoards({
    "https://zzfixturelux.bamboohr.com/careers/list": json({ result: [] }),
    "https://zzfixturelux.bamboohr.com/careers/company-info": json({ result: { name: " Zzfixturelux Beauty " } }),
  });
  const resolved = await resolveBoards(["Zzfixturelux Food and Drink Agency"], ["bamboohr"]);
  assert.equal(resolved.rejected[0]?.name, "Zzfixturelux Beauty");
});

test("turning one board away keeps probing, so the company's real board is still found", async () => {
  stubBoards({
    "https://zzfixturehello.zohorecruit.com/jobs/Careers": zohoPortal("Hitch"),
    "https://boards-api.greenhouse.io/v1/boards/zzfixturehello/jobs": json({
      jobs: [{ title: "QA", company_name: " Zzfixturehello " }],
    }),
  });
  const resolved = await resolveBoards(["Zzfixturehello"], ["zoho", "greenhouse"]);
  assert.equal(resolved.boards[0]?.source, "greenhouse");
  assert.equal(resolved.boards[0]?.name, "Zzfixturehello");
  assert.equal(resolved.boards[0]?.postings, 1);
  assert.deepEqual(resolved.unresolved, []);
  assert.equal(resolved.rejected[0]?.name, "Hitch");
});

test("a name the board states replaces one an earlier run guessed", async () => {
  recordLearnedBoards([{ source: "greenhouse", token: "zzfixturepeak", name: "Zzfixturepeak PEO" }]);
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/zzfixturepeak/jobs": json({
      jobs: [{ title: "PT", company_name: "Zzfixturepeak Physical Therapy" }],
    }),
  });
  await resolveBoards(["Zzfixturepeak Physical Therapy"], ["greenhouse"]);
  const learned = readLearned().find((b) => b.source === "greenhouse" && b.token === "zzfixturepeak");
  assert.equal(learned?.name, "Zzfixturepeak Physical Therapy");
});

test("a board turned away corrects the name an earlier run learned for it, and adds nothing new", async () => {
  recordLearnedBoards([{ source: "greenhouse", token: "zzfixturegym", name: "Zzfixturegym PEO" }]);
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/zzfixturegym/jobs": json({
      jobs: [{ title: "PT", company_name: "Zzfixturegym Physical Therapy" }],
    }),
    "https://zzfixturegym.zohorecruit.com/jobs/Careers": zohoPortal("Hitch"),
  });
  const resolved = await resolveBoards(["Zzfixturegym PEO"], ["greenhouse", "zoho"]);
  assert.deepEqual(resolved.unresolved, ["Zzfixturegym PEO"]);
  const learned = readLearned();
  assert.equal(
    learned.find((b) => b.token === "zzfixturegym" && b.source === "greenhouse")?.name,
    "Zzfixturegym Physical Therapy",
  );
  assert.equal(
    learned.some((b) => b.token === "zzfixturegym" && b.source === "zoho"),
    false,
    "a stranger's board is not learned",
  );
});

test("a regional Zoho row is weighed by its subdomain, so a first-word token stays a guess in any data centre", () => {
  const row = (token: string): CatalogRow => ({ source: "zoho", token, name: "Summit One", industry: "", country: "" });
  for (const token of ["summit:eu", "summit:in", "summit:com.au"]) {
    assert.equal(probeCandidates("Summit One", ["zoho"], [row(token)])[0]?.basis, "first word", token);
  }
  assert.equal(probeCandidates("Summit One", ["zoho"], [row("summitone:eu")])[0]?.basis, "catalog");
});

test("a regional Zoho row is probed at its own data centre, and a stranger's portal there is turned away", async () => {
  recordLearnedBoards([{ source: "zoho", token: "zzfixturesum:eu", name: "Zzfixturesum One" }]);
  stubBoards({ "https://zzfixturesum.zohorecruit.eu/jobs/Careers": zohoPortal("Zzfixturesum Energy") });
  const resolved = await resolveBoards(["Zzfixturesum One"], ["zoho"]);
  assert.deepEqual(resolved.unresolved, ["Zzfixturesum One"]);
  assert.deepEqual(resolved.rejected, [
    { source: "zoho", token: "zzfixturesum:eu", company: "Zzfixturesum One", name: "Zzfixturesum Energy" },
  ]);
});

test("regional Zoho rows resolve at .in and .com.au when the portal names the company", async () => {
  recordLearnedBoards([
    { source: "zoho", token: "zzfixtureindia:in", name: "Zzfixtureindia" },
    { source: "zoho", token: "zzfixtureau:com.au", name: "Zzfixtureau Group" },
  ]);
  stubBoards({
    "https://zzfixtureindia.zohorecruit.in/jobs/Careers": zohoPortal("Zzfixtureindia"),
    "https://zzfixtureau.zohorecruit.com.au/jobs/Careers": zohoPortal("Zzfixtureau Group Pty Ltd"),
  });
  const resolved = await resolveBoards(["Zzfixtureindia", "Zzfixtureau Group"], ["zoho"]);
  assert.deepEqual(resolved.unresolved, []);
  assert.deepEqual(
    resolved.boards.map((b) => [b.token, b.name]),
    [
      ["zzfixtureindia:in", "Zzfixtureindia"],
      ["zzfixtureau:com.au", "Zzfixtureau Group Pty Ltd"],
    ],
  );
});

test("a learned Zoho row on a custom domain that resolves privately is never probed", async () => {
  recordLearnedBoards([{ source: "zoho", token: "careers.zzfixture-private.example", name: "Zzfixtureprivate Works" }]);
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(urlOf(input));
    return new Response("", { status: 404 });
  }) as typeof fetch;
  setDnsLookupForTests(async () => ({ address: "10.0.0.9" }));
  try {
    const resolved = await resolveBoards(["Zzfixtureprivate Works"], ["zoho"]);
    assert.deepEqual(resolved.unresolved, ["Zzfixtureprivate Works"]);
    assert.equal(
      asked.some((url) => url.includes("zzfixture-private.example")),
      false,
      asked.join("\n"),
    );
  } finally {
    setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  }
});

test("property: a blind probe is a first-word guess exactly when its token is the name's first word alone", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (company) => {
      const first = firstWordToken(company);
      for (const candidate of probeCandidates(company, ["greenhouse"], [])) {
        assert.equal(candidate.basis === "first word", candidate.token === first, `${company} -> ${candidate.token}`);
      }
    }),
  );
});

const LEGAL_WORDS = ["inc", "llc", "ltd", "corp", "co", "gmbh", "plc", "the"];
const word = fc.stringMatching(/^[bcdfgkmnprstvz][aeiou][bcdfgkmnprstvz][aeiou][bcdfgkmnprstvz]{1,3}$/);

test("property: a legal suffix never changes the first token tried", () => {
  fc.assert(
    fc.property(word, word, fc.constantFrom(...LEGAL_WORDS), (first, second, legal) => {
      assert.equal(tokenCandidates(`${first} ${second} ${legal}`)[0], `${first}${second}`);
    }),
  );
});

test("property: every name is also tried with each suffix a board adds to claim a taken name", () => {
  fc.assert(
    fc.property(word, (name) => {
      const candidates = tokenCandidates(name);
      for (const suffix of ["inc", "careers", "jobs", "hq"]) assert.ok(candidates.includes(`${name}${suffix}`), suffix);
    }),
  );
});

test("property: token candidates are at least two characters and never repeat", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (company) => {
      const candidates = tokenCandidates(company);
      assert.equal(new Set(candidates).size, candidates.length, "no repeats");
      for (const token of candidates) assert.ok(token.length >= 2, token);
    }),
  );
  assert.ok(tokenCandidates("A B").includes("ab"), "two characters is enough");
});

test("symbols and runs of spaces separate words rather than joining or doubling them", () => {
  assert.ok(tokenCandidates("Goods&Services").includes("goods-services"));
  assert.ok(tokenCandidates("Blue   Coding").includes("blue-coding"));
  assert.equal(tokenCandidates("Blue   Coding").includes("blue---coding"), false);
});

test("a Zoho catch-all page for an unknown subdomain is not a board", async () => {
  stubBoards({ "https://zzfixturecatchall.zohorecruit.com/jobs/Careers": html("<title>Page does not exist</title>") });
  const resolved = await resolveBoards(["Zzfixturecatchall"], ["zoho"]);
  assert.deepEqual(resolved.unresolved, ["Zzfixturecatchall"]);
  assert.deepEqual(resolved.rejected, []);
});

test("a whole-name token resolves when the board's name cannot be read, on every platform that needs a second request", async () => {
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/zzfixturegh/jobs": json({ jobs: [] }),
    "https://api.lever.co/v0/postings/zzfixturelv?mode=json": json([]),
    "https://jobs.lever.co/zzfixturelv": html("<html><head></head></html>"),
    "https://zzfixturebh.bamboohr.com/careers/list": json({ result: [] }),
    // No hosted page at all for this one, so its name request is a 404.
    "https://api.lever.co/v0/postings/zzfixturelvgone?mode=json": json([]),
  });
  const resolved = await resolveBoards(
    ["Zzfixturegh", "Zzfixturelv", "Zzfixturebh", "Zzfixturelvgone"],
    ["greenhouse", "lever", "bamboohr"],
  );
  assert.deepEqual(
    resolved.boards.map((b) => [b.source, b.name, b.resolved_by]),
    [
      ["greenhouse", "Zzfixturegh", "whole name"],
      ["lever", "Zzfixturelv", "whole name"],
      ["bamboohr", "Zzfixturebh", "whole name"],
      ["lever", "Zzfixturelvgone", "whole name"],
    ],
  );
});

test("names are trimmed, blank ones skipped, and every probe is counted", async () => {
  stubBoards({ "https://zzfixturetrim.bamboohr.com/careers/list": json({ result: [] }) });
  const resolved = await resolveBoards(["  ", " Zzfixturetrim "], ["bamboohr"]);
  assert.deepEqual(resolved.unresolved, []);
  assert.equal(resolved.boards[0]?.company, "Zzfixturetrim");
  assert.equal(resolved.attempts, 1);
});

/** A user's name lookup for Guidehouse read an empty guessed Workable board while the list held its real Workday board. */
test("a company the list holds on a platform the resolver cannot probe resolves there, and no guess is tried", async () => {
  const catalog: CatalogRow[] = [
    {
      source: "workday",
      token: "guidehouse.wd1/external",
      name: "Guidehouse",
      industry: "management consulting",
      country: "united states",
    },
  ];
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(urlOf(input));
    return Response.json({ name: "Guidehouse", jobs: [] });
  }) as typeof fetch;
  const resolved = await resolveBoards(["Guidehouse"], ["workable", "greenhouse"], catalog);
  assert.deepEqual(resolved.unresolved, []);
  assert.deepEqual(
    resolved.boards.map(({ source, token, resolved_by }) => [source, token, resolved_by]),
    [["workday", "guidehouse.wd1/external", "catalog"]],
  );
  assert.deepEqual(asked, [], "no blind guess is probed");
});

test("a catalog row on a probeable platform is still probed beside a Workday row", async () => {
  const catalog: CatalogRow[] = [
    { source: "workday", token: "acmeco.wd1/external", name: "Acmeco", industry: "", country: "united states" },
    { source: "greenhouse", token: "acmeco", name: "Acmeco", industry: "x", country: "united states" },
  ];
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/acmeco/jobs": json({ jobs: [{ id: 1 }] }),
    "https://boards-api.greenhouse.io/v1/boards/acmeco": json({ name: "Acmeco" }),
  });
  const resolved = await resolveBoards(["Acmeco"], ["greenhouse", "workable"], catalog);
  assert.deepEqual(
    resolved.boards.map(({ source, token }) => [source, token]),
    [
      ["workday", "acmeco.wd1/external"],
      ["greenhouse", "acmeco"],
    ],
  );
});

test("an imported row with no dataset industry or country is not trusted unprobed", async () => {
  const catalog: CatalogRow[] = [{ source: "breezy", token: "amazon", name: "Amazon", industry: "", country: "" }];
  stubBoards({});
  const resolved = await resolveBoards(["Amazon"], ["greenhouse"], catalog);
  assert.deepEqual(resolved.boards, []);
  assert.deepEqual(resolved.unresolved, ["Amazon"]);
});

/** The list folds accents, so "Dörr Group" and "Dürr Group" share a lookup key; neither may be handed the other's board unprobed. */
test("an unprobed list row is trusted only under the company's own name, not one an accent fold made equal", async () => {
  const catalog: CatalogRow[] = [
    { source: "workday", token: "doerr.wd3/careers", name: "Dörr Group", industry: "automotive", country: "germany" },
    { source: "workday", token: "durr.wd3/careers", name: "Dürr Group", industry: "machinery", country: "germany" },
    { source: "workday", token: "cubic.wd1/cubic", name: "Cubic", industry: "defense", country: "united states" },
    { source: "workday", token: "cubic3.wd1/ext", name: "Cubic³", industry: "software", country: "united kingdom" },
  ];
  stubBoards({});
  for (const [company, token] of [
    ["Dörr Group", "doerr.wd3/careers"],
    ["Dürr Group", "durr.wd3/careers"],
    ["Cubic", "cubic.wd1/cubic"],
  ] as const) {
    const resolved = await resolveBoards([company], ["greenhouse"], catalog);
    assert.deepEqual(
      resolved.boards.filter((b) => b.source === "workday").map((b) => b.token),
      [token],
      company,
    );
  }
});

/** A listed Greenhouse board whose token is the name's first word still needs its name confirmed, but is still asked beside a listed Rippling board. */
test("a listed first-word board is still probed beside another listed board, and kept when its name confirms", async () => {
  const catalog: CatalogRow[] = [
    {
      source: "rippling",
      token: "fleet-data-centers",
      name: "Fleet Data Centers",
      industry: "it",
      country: "united states",
    },
    { source: "greenhouse", token: "fleet", name: "Fleet Data Centers", industry: "", country: "" },
  ];
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/fleet/jobs": json({ jobs: [{ id: 1 }] }),
    "https://boards-api.greenhouse.io/v1/boards/fleet": json({ name: "Fleet Data Centers" }),
  });
  const resolved = await resolveBoards(["Fleet Data Centers"], ["greenhouse", "lever"], catalog);
  assert.deepEqual(
    resolved.boards.map(({ source, token }) => [source, token]),
    [
      ["rippling", "fleet-data-centers"],
      ["greenhouse", "fleet"],
    ],
  );
});

/** The shipped list pairs "Cubic" with a Workday board and "Cubic³" with Ashby and Workable boards; a lookup for Cubic must not take Cubic³'s Ashby board on the list's say-so. */
test("a listed probeable board under another employer's name is not trusted for the company asked for", async () => {
  const catalog: CatalogRow[] = [
    {
      source: "workday",
      token: "cubic.wd1/cubic_usa_careers",
      name: "Cubic",
      industry: "information technology and services",
      country: "united states",
    },
    { source: "ashby", token: "cubic3", name: "Cubic³", industry: "computer software", country: "ireland" },
    { source: "workable", token: "cubic3", name: "Cubic³", industry: "", country: "" },
  ];
  stubBoards({
    "https://api.ashbyhq.com/posting-api/job-board/cubic3": json({ jobs: [{ id: 1 }] }),
    "https://jobs.ashbyhq.com/cubic3": html('<script>{"organization":{"name":"Cubic³"}}</script>'),
    "https://apply.workable.com/api/v1/widget/accounts/cubic3?details=true": json({ name: "Cubic³", jobs: [] }),
  });
  const resolved = await resolveBoards(["Cubic"], ["ashby", "workable"], catalog);
  assert.deepEqual(
    resolved.boards.map(({ source, token }) => [source, token]),
    [["workday", "cubic.wd1/cubic_usa_careers"]],
  );
  // Cubic³ asked for by its own name still gets its boards.
  const own = await resolveBoards(["Cubic³"], ["ashby", "workable"], catalog);
  assert.deepEqual(
    own.boards.map(({ source }) => source),
    ["ashby"],
  );
});

/** "AD Solutions" names a German environmental firm on JOIN and a US supplies firm on JazzHR; both are kept, and the caller is told they may be two employers. */
test("listed boards under one name but different industries or countries are kept and flagged as possibly different employers", async () => {
  const catalog: CatalogRow[] = [
    {
      source: "join",
      token: "ads-biogas",
      name: "AD Solutions",
      industry: "environmental services",
      country: "germany",
    },
    {
      source: "jazzhr",
      token: "adsolutions",
      name: "AD Solutions",
      industry: "business supplies and equipment",
      country: "united states",
    },
  ];
  stubBoards({});
  const resolved = await resolveBoards(["AD Solutions"], ["greenhouse"], catalog);
  assert.deepEqual(
    resolved.boards.map(({ source }) => source),
    ["join", "jazzhr"],
  );
  assert.deepEqual(resolved.ambiguous, [
    {
      company: "AD Solutions",
      boards: [
        { source: "join", token: "ads-biogas", industry: "environmental services", country: "germany" },
        {
          source: "jazzhr",
          token: "adsolutions",
          industry: "business supplies and equipment",
          country: "united states",
        },
      ],
    },
  ]);
  // One employer listed twice the same way is not ambiguous.
  const same = await resolveBoards(
    ["Dörr Group"],
    ["greenhouse"],
    [
      { source: "workday", token: "doerr.wd3/a", name: "Dörr Group", industry: "automotive", country: "germany" },
      { source: "personio", token: "doerr", name: "Dörr Group", industry: "automotive", country: "germany" },
    ],
  );
  assert.equal(same.ambiguous, undefined);
});

/** "Ably" is a UK software firm on Greenhouse and a South Korean one on SmartRecruiters; the probed board counts toward the ambiguity like the unprobed one. */
test("a name whose probed and listed boards disagree on industry or country is flagged too", async () => {
  const catalog: CatalogRow[] = [
    { source: "greenhouse", token: "ably", name: "Ably", industry: "computer software", country: "united kingdom" },
    { source: "smartrecruiters", token: "Ably", name: "Ably", industry: "apparel & fashion", country: "south korea" },
  ];
  stubBoards({
    "https://boards-api.greenhouse.io/v1/boards/ably/jobs": json({ jobs: [{ id: 1, company_name: "Ably" }] }),
  });
  const resolved = await resolveBoards(["Ably"], ["greenhouse"], catalog);
  assert.deepEqual(
    resolved.boards.map(({ source }) => source),
    ["smartrecruiters", "greenhouse"],
  );
  assert.deepEqual(resolved.ambiguous, [
    {
      company: "Ably",
      boards: [
        { source: "smartrecruiters", token: "Ably", industry: "apparel & fashion", country: "south korea" },
        { source: "greenhouse", token: "ably", industry: "computer software", country: "united kingdom" },
      ],
    },
  ]);
});
