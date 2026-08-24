import test from "node:test";
import assert from "node:assert/strict";

import { SOURCES, getSource, sourceForUrl } from "../src/core/sources.js";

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
