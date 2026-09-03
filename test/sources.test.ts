import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_SOURCES, SOURCES, getSource, sourceForUrl,
  isExcludedBoard,
  excludedBoardReason,
  EXCLUDED_BOARDS,
} from "../src/core/sources.js";

// §9.1: dover.io 301s to dover.com and holds no postings. The captured
// application was at app.dover.com/apply/{uuid}.
test("dover targets app.dover.com, not the dead dover.io", () => {
  const dover = getSource("dover");
  assert.ok(dover);
  assert.equal(dover.siteClause, "site:app.dover.com/apply/");
  assert.ok(dover.domains.includes("app.dover.com"));
});

test("a captured Dover apply URL resolves to the dover source", () => {
  assert.equal(
    sourceForUrl("https://app.dover.com/apply/deed/de63bc6b-7bf4-4409-914b-f43da7c64445"),
    "dover",
  );
});

// §9.2: careers.tellent.com serves Recruitee boards at Recruitee's /o/{slug}
// path under the parent company's domain.
test("recruitee also claims its careers.tellent.com white-label domain", () => {
  const recruitee = getSource("recruitee");
  assert.ok(recruitee);
  assert.equal(recruitee.siteClause, "(site:recruitee.com OR site:careers.tellent.com)");
  assert.deepEqual(recruitee.domains, ["recruitee.com", "careers.tellent.com"]);
});

test("a captured Tellent posting resolves to recruitee, not web", () => {
  assert.equal(
    sourceForUrl("https://careers.tellent.com/o/senior-quality-engineer-tellent-intelligence-ai"),
    "recruitee",
  );
  assert.equal(sourceForUrl("https://acme.recruitee.com/o/engineer"), "recruitee");
});

test("Notion public job documents are a default delegated-search source", () => {
  const notion = getSource("notion");
  assert.ok(notion);
  assert.deepEqual(notion.domains, ["notion.site"]);
  assert.equal(notion.siteClause, "site:notion.site");
  assert.equal(notion.structured, undefined, "Notion documents do not promise an authoritative posted date");
  assert.ok(DEFAULT_SOURCES.includes("notion"));
  assert.equal(sourceForUrl("https://example.notion.site/QA-Engineer-deadbeef"), "notion");
});

// A site: clause carrying a path is only meaningful if the domain list still
// holds a bare host, or sourceForUrl can never match a hit back to the source.
test("every source's domains are bare hosts, never paths", () => {
  for (const source of SOURCES) {
    for (const domain of source.domains) {
      assert.equal(domain, domain.split("/")[0], `${source.slug}: "${domain}" carries a path`);
      assert.ok(!domain.startsWith("site:"), `${source.slug}: "${domain}" is a clause, not a host`);
    }
  }
});

test("source slugs are unique", () => {
  const slugs = SOURCES.map((s) => s.slug);
  assert.equal(new Set(slugs).size, slugs.length);
});

// freshness 0 means "no window" in verify_jobs and filterFreshness. The Google
// recency parameter must agree, or a caller asking for no limit silently gets
// the tightest filter Google offers.
test("googleTimeParam: 0 hours means no recency filter, not the past hour", async () => {
  const { googleTimeParam } = await import("../src/core/searchPlan.js");
  assert.equal(googleTimeParam(0), "");
  assert.equal(googleTimeParam(-1), "");
  assert.equal(googleTimeParam(1), "&tbs=qdr:h");
  assert.equal(googleTimeParam(24), "&tbs=qdr:d");
});

test("Zoho's regional data centres are part of the Zoho source, not other sources", () => {
  // .in and .eu hold 1,561 of the catalogued Zoho boards between them. A
  // source that lists only .com cannot target them in a search, and cannot
  // recognise one of their postings as a Zoho posting either.
  const zoho = getSource("zoho");
  assert.ok(zoho);
  assert.deepEqual(zoho.domains, ["zohorecruit.com", "zohorecruit.in", "zohorecruit.eu", "zohorecruit.com.au"]);
  assert.equal(
    zoho.siteClause,
    "(site:zohorecruit.com OR site:zohorecruit.in OR site:zohorecruit.eu OR site:zohorecruit.com.au)",
  );
});

test("a posting on a regional Zoho host resolves to the zoho source", () => {
  assert.equal(sourceForUrl("https://facctum.zohorecruit.in/jobs/Careers"), "zoho");
  assert.equal(sourceForUrl("https://iconic-heads.zohorecruit.eu/jobs/Careers"), "zoho");
  assert.equal(sourceForUrl("https://acme.zohorecruit.com.au/jobs/Careers"), "zoho");
});

test("careerswift.ai is excluded, and says which failure it is", () => {
  assert.equal(isExcludedBoard("ashby", "careerswift.ai"), true);
  const reason = excludedBoardReason("ashby", "careerswift.ai");
  assert.match(reason!, /^undifferentiated:/, "the third reason is named, not folded into the other two");
  assert.match(reason!, /79/, "and the evidence is stated rather than asserted");
});

test("the exclusion list still states a reason for every entry", () => {
  // The list is short and evidenced on purpose; an entry with no stated failure
  // is how it turns into a blocklist nobody can argue with.
  for (const [key, reason] of EXCLUDED_BOARDS) {
    assert.match(reason, /^(re-posted|duplicated|undifferentiated):/, `${key} names its failure`);
    assert.ok(reason.length > 40, `${key} states evidence, not just a label`);
  }
});
