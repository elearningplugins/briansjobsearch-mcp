import test from "node:test";
import assert from "node:assert/strict";
import { tempDir } from "./helpers/tempDir.js";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { recordLearnedBoards, resetLearnedCache } from "../src/core/learnedBoards.js";
import fc from "fast-check";

import {
  CATALOG_LIMIT_DEFAULT,
  CATALOG_LIMIT_MAX,
  UNFILTERED_SLICE_MAX,
  atsToSource,
  careerUrl,
  catalogBoards,
  catalogIndustries,
  catalogMeta,
  gateCatalog,
  countCatalog,
  decodeCatalog,
  encodeCatalog,
  importedBoards,
  boardKey,
  catalogName,
  lookupByName,
  loadCatalog,
  normalizeCompanyName,
  resetCatalogCache,
  shippedCatalog,
  rowFromDataset,
  catalogSlice,
  isFixtureBoard,
} from "../src/core/catalog.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

/**
 * The two employers the Aug 25 QA run missed (#5), plus the trap that makes
 * fuzzy name matching unsafe: Greenhouse's "embrace" is a different company
 * from Zoho's "embracesoftwareinc".
 */
const SECOND_NATURE: CatalogRow = {
  source: "ashby",
  token: "second-nature",
  name: "Second Nature",
  industry: "computer software",
  country: "united states",
};
const EMBRACE_SOFTWARE: CatalogRow = {
  source: "zoho",
  token: "embracesoftwareinc",
  name: "Embrace Software Inc.",
  industry: "computer software",
  country: "united states",
};
const EMBRACE_TRAP: CatalogRow = {
  source: "greenhouse",
  token: "embrace",
  name: "Embrace",
  industry: "internet",
  country: "united states",
};
const ACME_UK: CatalogRow = {
  source: "ashby",
  token: "acme",
  name: "Acme",
  industry: "computer software",
  country: "united kingdom",
};
const HEALTHCO: CatalogRow = {
  source: "ashby",
  token: "healthco",
  name: "HealthCo",
  industry: "hospital & health care",
  country: "united states",
};

const FIXTURE: CatalogRow[] = [SECOND_NATURE, EMBRACE_SOFTWARE, EMBRACE_TRAP, ACME_UK, HEALTHCO];

/** A slice big enough to trip the unfiltered-slice guard. */
function bigSlice(n: number): CatalogRow[] {
  return Array.from({ length: n }, (_, i) => ({
    source: "ashby" as const,
    token: `board-${i}`,
    name: `Board ${i}`,
    industry: i % 2 ? "computer software" : "internet",
    country: "united states",
  }));
}

// ---------------------------------------------------------------------------
// Dataset mapping — the offline export step
// ---------------------------------------------------------------------------

test("the dataset's ATS labels map onto MCP board sources", () => {
  assert.equal(atsToSource("ashbyhq"), "ashby");
  assert.equal(atsToSource("AshbyHQ"), "ashby");
  assert.equal(atsToSource("greenhouse"), "greenhouse");
  assert.equal(atsToSource("zoho"), "zoho");
  assert.equal(atsToSource("dayforce"), "dayforce");
});

test("the dataset's own label spellings map, not just the tidy ones", () => {
  // The dataset says "trakstar_hire" and "oracle_hcm". Mapping only "trakstar"
  // and "oracle" silently dropped 1,497 and 887 companies from the export —
  // on two platforms expand_boards fully supports.
  assert.equal(atsToSource("trakstar_hire"), "trakstar");
  assert.equal(atsToSource("oracle_hcm"), "oracle");
  assert.equal(atsToSource("recruiterbox"), "trakstar", "Trakstar Hire's former name");
});

test("an ATS the MCP cannot expand maps to nothing, rather than to a guess", () => {
  // icims and paycom are in the dataset but have no board fetcher.
  assert.equal(atsToSource("icims"), null);
  assert.equal(atsToSource("paycom"), null);
  assert.equal(atsToSource(""), null);
});

test("a dataset row becomes a catalog row with lowercased geography and industry", () => {
  const row = rowFromDataset({
    name: "Second Nature",
    ats: "ashbyhq",
    slug: "second-nature",
    career_url: "https://jobs.ashbyhq.com/second-nature",
    industry: "Computer Software",
    country: "United States",
  });
  assert.deepEqual(row, {
    source: "ashby",
    token: "second-nature",
    name: "Second Nature",
    industry: "computer software",
    country: "united states",
  });
});

test("a row with no slug, or an unmappable ATS, is dropped from the export", () => {
  assert.equal(rowFromDataset({ name: "X", ats: "ashbyhq", slug: "" }), null);
  assert.equal(rowFromDataset({ name: "X", ats: "ashbyhq", slug: "   " }), null);
  assert.equal(rowFromDataset({ name: "X", ats: "icims", slug: "x" }), null);
});

test("a career_url is kept only when it is not derivable from the token", () => {
  // Derivable: storing it for 90k rows would double the file for nothing.
  const derivable = rowFromDataset({
    name: "Second Nature",
    ats: "ashbyhq",
    slug: "second-nature",
    career_url: "https://jobs.ashbyhq.com/second-nature",
  });
  assert.equal(derivable?.career_url, undefined);

  // Not derivable: a white-label host is the only way back to the board.
  const custom = rowFromDataset({
    name: "Tellent",
    ats: "recruitee",
    slug: "tellent",
    career_url: "https://careers.tellent.com/",
  });
  assert.equal(custom?.career_url, "https://careers.tellent.com/");
});

test("a career_url the ATS itself resolves back to this board is not stored", () => {
  // The dataset spells Greenhouse as boards.greenhouse.io while the template
  // uses job-boards.greenhouse.io. Both name the same board, so neither is
  // worth 4,500 stored strings.
  const gh = rowFromDataset(
    { name: "Ad Council", ats: "greenhouse", slug: "adcouncil", career_url: "https://boards.greenhouse.io/adcouncil" },
    boardFromUrl,
  );
  assert.equal(gh?.career_url, undefined);

  // ADP hangs an extra menu parameter off the same board.
  const adp = rowFromDataset(
    {
      name: "Acme",
      ats: "adp",
      slug: "33574b24-a1c3-467a-bbff-bb9062661715",
      career_url:
        "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=33574b24-a1c3-467a-bbff-bb9062661715&selectedMenuKey=CurrentOpenings",
    },
    boardFromUrl,
  );
  assert.equal(adp?.career_url, undefined);
});

test("a career_url on a regional host makes the row expandable, rather than merely stored", () => {
  // 1,605 of the catalogued Zoho boards live on .in, .eu or .com.au. The
  // dataset slug says only "facctum"; the URL is the thing that knows which
  // data centre, so the resolved token wins over the bare slug.
  const row = rowFromDataset(
    { name: "Facctum", ats: "zoho", slug: "facctum", career_url: "https://facctum.zohorecruit.in/jobs/Careers" },
    boardFromUrl,
  );
  assert.equal(row?.token, "facctum:in");
  assert.equal(row?.career_url, undefined, "the URL is now derivable from the token");
  assert.equal(careerUrl(row!), "https://facctum.zohorecruit.in/jobs/Careers");
});

test("the career URL is believed over the slug, because it is what the company publishes", () => {
  // Reversed after auditing the export: 11,687 rows — one in eight — carried a
  // slug that could not address their board at all. Paylocity boards are keyed
  // by UUID and the slug is a decorative name; Oracle's token is a whole host
  // and site. In both the URL is the only thing that can reach the board.
  const paylocity = rowFromDataset(
    {
      name: "ADC Therapeutics",
      ats: "paylocity",
      slug: "ADC-Therapeutics",
      career_url: "https://recruiting.paylocity.com/recruiting/jobs/All/8759d8d9-b6f5-49b5-b817-f3c4f69a25ed/ADC",
    },
    boardFromUrl,
  );
  assert.equal(paylocity?.token, "8759d8d9-b6f5-49b5-b817-f3c4f69a25ed");

  const oracle = rowFromDataset(
    {
      name: "Eord",
      ats: "oracle_hcm",
      slug: "eord",
      career_url: "https://eord.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1",
    },
    boardFromUrl,
  );
  assert.equal(oracle?.token, "eord.fa.us2.oraclecloud.com:CX_1");
});

test("a career URL for a different platform never overrides the slug", () => {
  // A Greenhouse company whose careers page links to a Lever board is two
  // boards, not a correction — adopting across platforms would repoint it.
  const row = rowFromDataset(
    { name: "Acme", ats: "greenhouse", slug: "acme", career_url: "https://jobs.lever.co/acmeholdings" },
    boardFromUrl,
  );
  assert.equal(row?.token, "acme");
  assert.equal(row?.career_url, "https://jobs.lever.co/acmeholdings");
});

test("a token is stored in the form the platform actually answers to", () => {
  // Uppercase subdomains dedupe as two boards; a percent-encoded token gets
  // encoded a second time when the board is fetched, and reaches nothing.
  const trakstar = rowFromDataset({ name: "Adgistics", ats: "trakstar_hire", slug: "Adgistics" }, boardFromUrl);
  assert.equal(trakstar?.token, "adgistics");
  const ashby = rowFromDataset({ name: "1st Formations", ats: "ashbyhq", slug: "1st%20formations" }, boardFromUrl);
  assert.equal(ashby?.token, "1st formations");
});

test("without a resolver, only an exactly-matching career_url is dropped", () => {
  // The default is deliberately conservative: keep the URL unless the template
  // reproduces it character for character.
  const row = rowFromDataset({
    name: "Ad Council",
    ats: "greenhouse",
    slug: "adcouncil",
    career_url: "https://boards.greenhouse.io/adcouncil",
  });
  assert.equal(row?.career_url, "https://boards.greenhouse.io/adcouncil");
  const exact = rowFromDataset({
    name: "X",
    ats: "greenhouse",
    slug: "x",
    career_url: "https://job-boards.greenhouse.io/x/",
  });
  assert.equal(exact?.career_url, undefined);
});

test("every catalog row yields a career_url, derived when it was not stored", () => {
  assert.equal(careerUrl(SECOND_NATURE), "https://jobs.ashbyhq.com/second-nature");
  assert.equal(careerUrl(EMBRACE_SOFTWARE), "https://embracesoftwareinc.zohorecruit.com/jobs/Careers");
  assert.equal(careerUrl(EMBRACE_TRAP), "https://job-boards.greenhouse.io/embrace");
  assert.equal(careerUrl({ ...ACME_UK, career_url: "https://careers.acme.example/" }), "https://careers.acme.example/");
});

// ---------------------------------------------------------------------------
// Encode / decode — the shipped file
// ---------------------------------------------------------------------------

test("the encoded catalog round-trips every row unchanged", () => {
  const encoded = encodeCatalog(FIXTURE, { version: "v1", generated_at: "2026-08-26T00:00:00Z" });
  const decoded = decodeCatalog(encoded);
  assert.equal(decoded.version, "v1");
  assert.equal(decoded.generated_at, "2026-08-26T00:00:00Z");
  assert.deepEqual(decoded.rows, FIXTURE);
});

test("encoding drops a duplicate source:token, keeping the first row", () => {
  const dup = { ...SECOND_NATURE, name: "Second Nature (dupe)" };
  const decoded = decodeCatalog(encodeCatalog([SECOND_NATURE, dup], { version: "v1" }));
  assert.equal(decoded.rows.length, 1);
  assert.equal(decoded.rows[0]?.name, "Second Nature");
});

/** The 2026-12-29 refresh offered 2,320 boards already shipped in other capitals ("GUI1004GGINC" beside "gui1004gginc"), and the boards read the same either way. */
test("encoding drops a token that differs only in capitals, filling the kept row's gaps", () => {
  const upper = {
    ...SECOND_NATURE,
    token: "Second-Nature",
    name: "Second Nature Inc",
    career_url: "https://jobs.ashbyhq.com/Second-Nature",
  };
  const decoded = decodeCatalog(encodeCatalog([{ ...SECOND_NATURE, country: "" }, upper], { version: "v1" }));
  assert.equal(decoded.rows.length, 1);
  assert.equal(decoded.rows[0]?.token, "second-nature");
  assert.equal(decoded.rows[0]?.name, "Second Nature");
  assert.equal(decoded.rows[0]?.country, "united states");
  assert.equal(decoded.rows[0]?.career_url, "https://jobs.ashbyhq.com/Second-Nature");
});

test("a GoHire board's code and its full address are one board", () => {
  const slug = {
    ...SECOND_NATURE,
    source: "gohire" as const,
    token: "the-27th-parallel-fivs9w8z",
    name: "The 27th Parallel",
  };
  const code = { ...slug, token: "FiVs9w8z", name: "FiVs9w8z" };
  assert.equal(boardKey("gohire", code.token), boardKey("gohire", slug.token));
  assert.notEqual(boardKey("greenhouse", "a-b"), boardKey("greenhouse", "b"));
  const { added } = importedBoards([slug], [{ credit: "registry", rows: [code] }]);
  assert.deepEqual(added, []);
});

test("a refresh adds only boards it does not already have in any capitals", () => {
  const existing = [SECOND_NATURE];
  const offered = [
    { ...SECOND_NATURE, token: "SECOND-NATURE", industry: "", country: "" },
    { ...SECOND_NATURE, token: "third-nature" },
    { ...SECOND_NATURE, token: "Third-Nature" },
  ];
  const { added } = importedBoards(existing, [{ credit: "registry", rows: offered }]);
  assert.deepEqual(
    added.map(({ row, from }) => [row.token, from]),
    [["third-nature", "registry"]],
  );
});

test("the same token on two different platforms is two boards, not a duplicate", () => {
  const gh = { ...SECOND_NATURE, source: "greenhouse" as const };
  const decoded = decodeCatalog(encodeCatalog([SECOND_NATURE, gh], { version: "v1" }));
  assert.equal(decoded.rows.length, 2);
});

test("decoding rejects a payload whose field order is not the one it was written with", () => {
  const encoded = encodeCatalog(FIXTURE, { version: "v1" });
  const tampered = { ...encoded, fields: ["token", "source", "name", "industry", "country", "career_url"] };
  assert.throws(() => decodeCatalog(tampered), /field/i);
});

// ---------------------------------------------------------------------------
// catalogBoards — filtering
// ---------------------------------------------------------------------------

test("filtering by source, country and industry narrows to that slice", () => {
  const out = catalogBoards({ sources: ["ashby"], country: "united states", industry: "computer software" }, FIXTURE);
  assert.deepEqual(out.boards, [{ source: "ashby", token: "second-nature" }]);
  assert.equal(out.total, 1);
});

test("filters are case- and whitespace-insensitive, because the dataset is free text", () => {
  const out = catalogBoards({ sources: ["Ashby"], country: " United States ", industry: "Computer Software" }, FIXTURE);
  assert.equal(out.total, 1);
  assert.equal(out.boards[0]?.token, "second-nature");
});

test("several sources are a union, not an intersection", () => {
  const out = catalogBoards({ sources: ["ashby", "zoho"], country: "united states" }, FIXTURE);
  assert.deepEqual(
    out.boards.map((b) => b.token),
    ["second-nature", "embracesoftwareinc", "healthco"],
  );
});

test("an omitted filter does not narrow: no country returns every country", () => {
  const out = catalogBoards({ sources: ["ashby"] }, FIXTURE);
  assert.deepEqual(
    out.boards.map((b) => b.token),
    ["second-nature", "acme", "healthco"],
  );
});

test("an unknown source or industry returns an empty slice, not the whole catalog", () => {
  assert.equal(catalogBoards({ sources: ["nosuchats"] }, FIXTURE).total, 0);
  assert.equal(catalogBoards({ industry: "underwater basket weaving" }, FIXTURE).total, 0);
  assert.equal(catalogBoards({ country: "atlantis" }, FIXTURE).total, 0);
});

test("catalogBoards takes no title parameter — roles stay on expand_boards", () => {
  // The contract is structural: anything title-shaped must be inert here.
  const withTitle = catalogBoards({ sources: ["ashby"], title: "QA Engineer" } as never, FIXTURE);
  assert.deepEqual(catalogBoards({ sources: ["ashby"] }, FIXTURE).boards, withTitle.boards);
});

// ---------------------------------------------------------------------------
// catalogBoards — caps and paging
// ---------------------------------------------------------------------------

test("the default page is 50 boards", () => {
  assert.equal(CATALOG_LIMIT_DEFAULT, 50);
  const out = catalogBoards({ sources: ["ashby"], industry: "computer software" }, bigSlice(600));
  assert.equal(out.boards.length, 50);
  assert.equal(out.limit, 50);
});

/**
 * The page cap is a convenience for a caller who wants one screenful, never a
 * ceiling on what can be read. A run that must reach every board asks for the
 * whole slice with `limit: 0`; paging 126,000 boards two hundred at a time is a
 * way to lose count, not a safety feature.
 */
test("limit pages by default and lifts entirely at 0", () => {
  assert.equal(CATALOG_LIMIT_MAX, 200);
  const over = catalogBoards({ limit: 5000, industry: "computer software" }, bigSlice(600));
  assert.equal(over.boards.length, 200, "an explicit oversized limit still pages at the cap");
  assert.equal(over.limit, 200);

  const everything = catalogBoards({ limit: 0, industry: "computer software" }, bigSlice(600));
  assert.equal(everything.boards.length, everything.total, "limit 0 must serve the whole slice");
  assert.ok(everything.boards.length > CATALOG_LIMIT_MAX, "and reach past the page cap");
  assert.equal(everything.complete, true, "a whole slice is complete");
  assert.equal(everything.next_offset, null, "and has nothing left to page to");

  const negative = catalogBoards({ limit: -7, industry: "computer software" }, bigSlice(600));
  assert.equal(negative.boards.length, negative.total, "negative reads the same as 0: no limit");
});

test("exactly `limit` rows is a complete slice; one more is not", () => {
  const exact = catalogBoards({ limit: 3 }, FIXTURE.slice(0, 3));
  assert.equal(exact.complete, true);
  assert.equal(exact.next_offset, null);

  const overflowing = catalogBoards({ limit: 3 }, FIXTURE.slice(0, 4));
  assert.equal(overflowing.complete, false);
  assert.equal(overflowing.next_offset, 3);
});

test("offset pages forward and the pages do not overlap", () => {
  const catalog = bigSlice(120).filter((r) => r.industry === "computer software"); // 60 rows
  const first = catalogBoards({ limit: 50, industry: "computer software" }, catalog);
  const second = catalogBoards({ limit: 50, offset: 50, industry: "computer software" }, catalog);
  assert.equal(first.next_offset, 50);
  assert.equal(second.boards.length, 10);
  assert.equal(second.next_offset, null);
  assert.equal(second.complete, false, "a later page never claims to be the whole slice");
  const overlap = first.boards.filter((b) => second.boards.some((o) => o.token === b.token));
  assert.deepEqual(overlap, []);
});

test("an offset past the end returns nothing rather than wrapping", () => {
  const out = catalogBoards({ offset: 999 }, FIXTURE);
  assert.deepEqual(out.boards, []);
  assert.equal(out.total, FIXTURE.length, "total still describes the whole slice");
  assert.equal(out.next_offset, null);
});

test("a negative offset is treated as the first page", () => {
  const out = catalogBoards({ offset: -5, limit: 2 }, FIXTURE);
  assert.equal(out.boards[0]?.token, "second-nature");
});

test("total counts the filtered slice before the cap, so a page never implies completeness", () => {
  const out = catalogBoards({ sources: ["ashby"], industry: "computer software", limit: 50 }, bigSlice(600));
  assert.equal(out.total, 300);
  assert.equal(out.boards.length, 50);
  assert.equal(out.complete, false);
  assert.ok(
    out.warnings.some((w) => w.includes("50") && w.includes("300")),
    "the warning states the slice it actually covered",
  );
});

// ---------------------------------------------------------------------------
// The unfiltered-slice guard
// ---------------------------------------------------------------------------

test("a large slice with no industry filter warns and refuses to page without an opt-in", () => {
  assert.equal(UNFILTERED_SLICE_MAX, 1000);
  const out = catalogBoards({ sources: ["ashby"] }, bigSlice(1001));
  assert.equal(out.boards.length, 50, "the first page is still served");
  assert.equal(out.next_offset, null, "but paging through 1001 boards needs an explicit opt-in");
  assert.ok(out.warnings.some((w) => /industry/i.test(w)));
});

test("the opt-in restores paging through a large unfiltered slice", () => {
  const out = catalogBoards({ sources: ["ashby"], allow_unfiltered: true }, bigSlice(1001));
  assert.equal(out.next_offset, 50);
});

test("an industry filter is itself the opt-in: a large filtered slice pages freely", () => {
  const catalog = bigSlice(4000).filter((r) => r.industry === "computer software"); // 2000 rows
  const out = catalogBoards({ sources: ["ashby"], industry: "computer software" }, catalog);
  assert.equal(out.total, 2000);
  assert.equal(out.next_offset, 50);
  assert.equal(
    out.warnings.some((w) => /industry/i.test(w)),
    false,
  );
});

test("the guard trips above the threshold, not at it", () => {
  assert.equal(catalogBoards({ sources: ["ashby"] }, bigSlice(1000)).next_offset, 50);
  assert.equal(catalogBoards({ sources: ["ashby"] }, bigSlice(1001)).next_offset, null);
});

// ---------------------------------------------------------------------------
// Name lookup — and the Embrace trap
// ---------------------------------------------------------------------------

test("a name lookup finds the board without probing four ATS platforms", () => {
  assert.deepEqual(lookupByName("Second Nature", FIXTURE), [SECOND_NATURE]);
  assert.deepEqual(lookupByName("  second   nature  ", FIXTURE), [SECOND_NATURE]);
});

test("legal suffixes and punctuation do not stop a name matching", () => {
  assert.deepEqual(lookupByName("Embrace Software Inc.", FIXTURE), [EMBRACE_SOFTWARE]);
  assert.deepEqual(lookupByName("Embrace Software, LLC", FIXTURE), [EMBRACE_SOFTWARE]);
});

test("the Embrace trap: a bare name never fuzzy-matches a longer company", () => {
  // greenhouse:embrace is a different company from zoho:embracesoftwareinc.
  assert.deepEqual(lookupByName("Embrace", FIXTURE), [EMBRACE_TRAP]);
  assert.deepEqual(lookupByName("Embrace Softwar", FIXTURE), []);
  assert.deepEqual(lookupByName("Second", FIXTURE), []);
});

test("a name on two platforms returns both candidates rather than guessing", () => {
  const twin = { ...SECOND_NATURE, source: "greenhouse" as const, token: "secondnature" };
  const hits = lookupByName("Second Nature", [...FIXTURE, twin]);
  assert.equal(hits.length, 2);
  assert.deepEqual(
    hits.map((r) => r.source),
    ["ashby", "greenhouse"],
  );
});

test("a source hint narrows an ambiguous name to one board", () => {
  const twin = { ...SECOND_NATURE, source: "greenhouse" as const, token: "secondnature" };
  const hits = lookupByName("Second Nature", [...FIXTURE, twin], { source: "greenhouse" });
  assert.deepEqual(hits, [twin]);
});

test("an empty or punctuation-only name matches nothing", () => {
  assert.deepEqual(lookupByName("", FIXTURE), []);
  assert.deepEqual(lookupByName("   ", FIXTURE), []);
  assert.deepEqual(lookupByName("!!!", FIXTURE), []);
  assert.deepEqual(lookupByName("Inc.", FIXTURE), []);
});

test("normalizeCompanyName strips exactly the legal suffixes, not word stems", () => {
  assert.equal(normalizeCompanyName("Embrace Software Inc."), "embrace software");
  assert.equal(normalizeCompanyName("The Incline Co"), "incline");
  // "Incline" begins with "inc" and must survive intact.
  assert.equal(normalizeCompanyName("Incline"), "incline");
});

// ---------------------------------------------------------------------------
// Reporting helpers
// ---------------------------------------------------------------------------

test("the industries of a slice are listed once each, in order of size", () => {
  const catalog = [...FIXTURE, { ...HEALTHCO, token: "healthco2" }];
  // Two industries tie at two boards each, so the tie breaks alphabetically
  // rather than by whichever the catalog happened to list first.
  assert.deepEqual(catalogIndustries(catalog, { sources: ["ashby"] }), [
    { industry: "computer software", boards: 2 },
    { industry: "hospital & health care", boards: 2 },
  ]);
});

test("countCatalog reports boards per source across the whole catalog", () => {
  assert.deepEqual(countCatalog(FIXTURE), [
    { source: "ashby", boards: 3 },
    { source: "greenhouse", boards: 1 },
    { source: "zoho", boards: 1 },
  ]);
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const anyText = fc.oneof(fc.string(), fc.constantFrom("__proto__", "constructor", "toString", "", " ", "\n\t", "Inc."));

const rowArb: fc.Arbitrary<CatalogRow> = fc.record({
  source: fc.constantFrom("ashby", "greenhouse", "lever", "zoho"),
  token: fc.string({ minLength: 1, maxLength: 12 }),
  name: anyText,
  industry: fc.constantFrom("computer software", "internet", "hospital & health care", ""),
  country: fc.constantFrom("united states", "united kingdom", "india", ""),
}) as fc.Arbitrary<CatalogRow>;

test("property: every returned board came from the catalog, unchanged", () => {
  fc.assert(
    fc.property(
      fc.array(rowArb, { maxLength: 60 }),
      fc.integer({ min: -5, max: 80 }),
      fc.integer({ min: -5, max: 300 }),
      (rows, offset, limit) => {
        const out = catalogBoards({ offset, limit, allow_unfiltered: true }, rows);
        for (const board of out.boards) {
          assert.ok(
            rows.some((r) => r.source === board.source && r.token === board.token),
            "catalogBoards must never synthesise a board",
          );
        }
      },
    ),
  );
});

test("property: a page never exceeds the cap, and total is never below what was returned", () => {
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 60 }), fc.integer({ min: -5, max: 300 }), (rows, limit) => {
      const out = catalogBoards({ limit, allow_unfiltered: true }, rows);
      assert.ok(out.boards.length <= CATALOG_LIMIT_MAX);
      // A reported limit of 0 means no limit, as it does on the way in; it is always a finite number, so it survives JSON.
      assert.ok(Number.isFinite(out.limit));
      if (out.limit > 0) assert.ok(out.boards.length <= out.limit);
      else assert.equal(out.boards.length, out.total);
      assert.ok(out.total >= out.boards.length);
    }),
  );
});

test("property: paging with the returned next_offset visits every board exactly once", () => {
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 60 }), fc.integer({ min: 1, max: 7 }), (rows, limit) => {
      const unique = new Map(rows.map((r) => [`${r.source}:${r.token}`, r]));
      const seen: string[] = [];
      let offset: number | null = 0;
      let guard = 0;
      while (offset !== null && guard++ < 200) {
        const page: ReturnType<typeof catalogBoards> = catalogBoards({ limit, offset, allow_unfiltered: true }, [
          ...unique.values(),
        ]);
        seen.push(...page.boards.map((b) => `${b.source}:${b.token}`));
        offset = page.next_offset;
      }
      assert.deepEqual(seen, [...unique.keys()], "conservation: every board once, in catalog order");
    }),
  );
});

test("property: filtering is a subset of the unfiltered slice", () => {
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 60 }), fc.constantFrom("ashby", "zoho"), (rows, source) => {
      const filtered = catalogBoards({ sources: [source], limit: 200, allow_unfiltered: true }, rows);
      const all = catalogBoards({ limit: 200, allow_unfiltered: true }, rows);
      assert.ok(filtered.total <= all.total);
      for (const board of filtered.boards) assert.equal(board.source, source);
    }),
  );
});

test("property: lookupByName never throws and only returns rows whose name normalises equal", () => {
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 40 }), anyText, (rows, name) => {
      const hits = lookupByName(name, rows);
      const wanted = normalizeCompanyName(name);
      const squashed = wanted.replace(/[\s-]/g, "");
      for (const hit of hits) {
        assert.notEqual(wanted, "");
        const rowName = normalizeCompanyName(hit.name);
        assert.ok(
          rowName === wanted || rowName.replace(/[\s-]/g, "") === squashed,
          `lookupByName("${name}") returned ${hit.name} (${rowName})`,
        );
      }
    }),
  );
});

test("property: normalizeCompanyName is idempotent", () => {
  fc.assert(
    fc.property(anyText, (name) => {
      const once = normalizeCompanyName(name);
      assert.equal(normalizeCompanyName(once), once);
    }),
  );
});

test("property: careerUrl always returns an absolute https URL for a mappable row", () => {
  fc.assert(
    fc.property(rowArb, (row) => {
      const url = careerUrl({ ...row, token: row.token.replace(/[^\w-]/g, "") || "x" });
      assert.match(url, /^https:\/\//);
      assert.doesNotThrow(() => new URL(url));
    }),
  );
});

test("property: encode/decode round-trips any catalog", () => {
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 40 }), (rows) => {
      // fast-check hands back null-prototype records; spread them so the
      // comparison is about the values, not the prototype.
      // Unique the way the list is: one board per token in any capitals.
      const seen = new Set<string>();
      const unique = rows
        .filter(
          (r) =>
            !seen.has(`${r.source}:${r.token.trim().toLowerCase()}`) &&
            seen.add(`${r.source}:${r.token.trim().toLowerCase()}`),
        )
        .map((r) => ({ ...r }));
      assert.deepEqual(decodeCatalog(encodeCatalog(unique, { version: "v1" })).rows, unique);
    }),
  );
});

// ---------------------------------------------------------------------------
// Mutation-driven tests. Each of these was written because a mutant survived
// the suite above, and names the behaviour that mutant changed.
// ---------------------------------------------------------------------------

test("every platform's derived career_url resolves back to the same board", () => {
  // Kills the StringLiteral survivors across the whole CAREER_URL table: only
  // four of the twenty templates were asserted, so a typo in the other sixteen
  // would have produced a URL that points at nothing.
  const tokens: Partial<Record<string, string>> = {
    workday: "acme.wd1/careers",
    oracle: "acme.fa.oraclecloud.com:CX_2",
    jobdiva: "j12345:acme",
    adp: "33574b24-a1c3-467a-bbff-bb9062661715",
    paylocity: "5f1c3a2e-0000-4444-8888-abcdefabcdef",
    ultipro: "acme/298dfc8d-0342-49c0-a4dc-8a2c3497b3bd",
  };
  const sources = [
    "greenhouse",
    "lever",
    "ashby",
    "smartrecruiters",
    "breezy",
    "rippling",
    "join",
    "personio",
    "jobvite",
    "jazzhr",
    "isolved",
    "jobscore",
    "gohire",
    "bamboohr",
    "applicantpro",
    "trakstar",
    "pinpoint",
    "teamtailor",
    "recruitee",
    "workable",
    "zoho",
    "workday",
    "ultipro",
  ] as const;

  for (const source of sources) {
    const token = tokens[source] ?? "acme";
    const url = careerUrl({ source, token, name: "Acme", industry: "", country: "" } as CatalogRow);
    assert.match(url, /^https:\/\//, `${source} must yield an absolute URL`);
    const ref = boardFromUrl(url);
    assert.deepEqual(ref, { source, token }, `${source}: ${url} must read back as the board it was built from`);
  }
});

test("Workday and Oracle rebuild the composite tokens their URLs encode", () => {
  // Kills the split() and ?? survivors: both tokens carry two parts, and a
  // template that drops the second half names a board that does not exist.
  assert.equal(
    careerUrl({ source: "workday", token: "acme.wd1/careers", name: "", industry: "", country: "" }),
    "https://acme.wd1.myworkdayjobs.com/careers",
  );
  assert.equal(
    careerUrl({ source: "oracle", token: "acme.fa.oraclecloud.com:CX_2", name: "", industry: "", country: "" }),
    "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_2",
  );
  // Oracle's site defaults to CX_1 when the token names no site.
  assert.equal(
    careerUrl({ source: "oracle", token: "acme.fa.oraclecloud.com", name: "", industry: "", country: "" }),
    "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1",
  );
});

test("a career_url differing only in case or a trailing slash is not stored", () => {
  // Kills the trim/toUpperCase/regex survivors in the URL comparison.
  for (const url of [
    "https://jobs.ashbyhq.com/acme/",
    "  https://jobs.ashbyhq.com/acme  ",
    "https://JOBS.ashbyhq.com/acme",
  ]) {
    assert.equal(
      rowFromDataset({ name: "Acme", ats: "ashbyhq", slug: "acme", career_url: url })?.career_url,
      undefined,
      url,
    );
  }
});

test("a resolver that recognises no board leaves the career_url stored", () => {
  // Kills the optional-chaining survivor: with `ref?.source` mutated to
  // `ref.source` this throws, and nothing had ever passed a resolver that
  // returns null for a URL it cannot read.
  const row = rowFromDataset(
    { name: "Acme", ats: "ashbyhq", slug: "acme", career_url: "https://careers.acme.example/" },
    () => null,
  );
  assert.equal(row?.career_url, "https://careers.acme.example/");
});

test("dataset text is trimmed, not merely copied", () => {
  // Kills the `?? \"\"` and StringLiteral survivors on each field.
  const row = rowFromDataset({
    name: "  Acme  ",
    ats: " ashbyhq ",
    slug: " acme ",
    industry: " Computer Software ",
    country: " United States ",
  });
  assert.deepEqual(row, {
    source: "ashby",
    token: "acme",
    name: "Acme",
    industry: "computer software",
    country: "united states",
  });
});

test("a dataset row missing every optional field still becomes a usable board", () => {
  assert.deepEqual(rowFromDataset({ ats: "lever", slug: "acme" }), {
    source: "lever",
    token: "acme",
    name: "",
    industry: "",
    country: "",
  });
});

test("normalizeCompanyName collapses runs of whitespace to single spaces", () => {
  // Kills the /\s+/g → /\s/g and join(" ") → join("") survivors.
  assert.equal(normalizeCompanyName("Second   Nature"), "second nature");
  assert.equal(normalizeCompanyName("Second\t\nNature"), "second nature");
  assert.equal(normalizeCompanyName("Second Nature Inc"), "second nature");
});

test("normalizeCompanyName returns the empty string for a name with nothing in it", () => {
  assert.equal(normalizeCompanyName("!!!"), "");
  assert.equal(normalizeCompanyName(""), "");
});

test("the slice warning names the exact rows it covered", () => {
  // Kills the `offset + 1` arithmetic survivors: an off-by-one in the warning
  // is how a caller mis-pages and silently skips a board.
  const out = catalogBoards({ limit: 2, offset: 1 }, FIXTURE);
  assert.ok(
    out.warnings.some((w) => w.includes("2-3 of 5")),
    `expected a "2-3 of 5" slice warning, got: ${JSON.stringify(out.warnings)}`,
  );
});

test("a complete slice warns about nothing", () => {
  const out = catalogBoards({ limit: 50 }, FIXTURE);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.complete, true);
});

test("an empty `sources` array does not filter, and an empty string in one is ignored", () => {
  // Kills the ArrayDeclaration and MethodExpression survivors on the filter.
  assert.equal(catalogBoards({ sources: [] }, FIXTURE).total, FIXTURE.length);
  assert.equal(catalogBoards({ sources: ["", "  "] }, FIXTURE).total, FIXTURE.length);
  assert.equal(catalogBoards({ sources: ["", "zoho"] }, FIXTURE).total, 1);
});

test("catalogIndustries respects the country filter and ignores blank industries", () => {
  // Kills the filter and ConditionalExpression survivors in catalogIndustries.
  const catalog = [...FIXTURE, { ...HEALTHCO, token: "blank", industry: "" }];
  assert.deepEqual(catalogIndustries(catalog, { country: "united kingdom" }), [
    { industry: "computer software", boards: 1 },
  ]);
  assert.equal(
    catalogIndustries(catalog).some((i) => i.industry === ""),
    false,
    "a board with no industry is not an industry",
  );
});

test("catalogIndustries orders by board count before it orders by name", () => {
  // Kills the `-` → `+` and `||` → `&&` survivors in the comparator: "internet"
  // sorts after "computer software" alphabetically but must come first here.
  const catalog: CatalogRow[] = [
    ...Array.from({ length: 3 }, (_, i) => ({
      source: "ashby" as const,
      token: `i${i}`,
      name: "",
      industry: "internet",
      country: "us",
    })),
    { source: "ashby", token: "c1", name: "", industry: "computer software", country: "us" },
  ];
  assert.deepEqual(catalogIndustries(catalog), [
    { industry: "internet", boards: 3 },
    { industry: "computer software", boards: 1 },
  ]);
});

test("countCatalog orders by board count before it orders by name", () => {
  const catalog: CatalogRow[] = [
    { source: "zoho", token: "a", name: "", industry: "", country: "" },
    { source: "zoho", token: "b", name: "", industry: "", country: "" },
    { source: "ashby", token: "c", name: "", industry: "", country: "" },
  ];
  assert.deepEqual(countCatalog(catalog), [
    { source: "zoho", boards: 2 },
    { source: "ashby", boards: 1 },
  ]);
});

test("an unversioned in-memory catalog says so rather than borrowing a version", () => {
  assert.equal(catalogBoards({}, FIXTURE).catalog_version, "unversioned");
});

// ---------------------------------------------------------------------------
// The shipped file. These read data/catalog/boards-v1.json.gz, which is checked
// in — no network, and a missing or corrupt export fails here rather than in a
// user's session.
// ---------------------------------------------------------------------------

test("the shipped catalog loads, is versioned, and holds the boards it claims", () => {
  resetCatalogCache();
  const rows = loadCatalog();
  assert.ok(rows.length > 50_000, `expected a substantial catalog, got ${rows.length} rows`);
  assert.equal(catalogBoards({ limit: 1 }, rows).catalog_version, "v1");
  // Memoised: the second call must be the same array, not a second parse.
  assert.equal(loadCatalog(), rows);
});

test("the shipped catalog does not carry Jobvite's bare job path as a board", () => {
  const rows = loadCatalog();
  assert.equal(
    rows.some((r) => r.source === "jobvite" && r.token === "job"),
    false,
  );
});

test("the shipped catalog contains the two boards the Aug 25 run missed", () => {
  const rows = loadCatalog();
  assert.deepEqual(
    lookupByName("Second Nature", rows).filter((r) => r.source === "ashby"),
    [
      {
        source: "ashby",
        token: "second-nature",
        name: "Second Nature",
        industry: "computer software",
        country: "united states",
      },
    ],
  );
  assert.deepEqual(lookupByName("Embrace Software Inc.", rows), [
    {
      source: "zoho",
      token: "embracesoftwareinc",
      name: "Embrace Software Inc.",
      industry: "computer software",
      country: "united states",
    },
  ]);
});

test("the Ashby US software slice still pages to Second Nature at offset 450", () => {
  // The repro of experiment A2 in #8: a cap-50 first page misses this board and
  // paging finds it, which is the whole argument for offset existing.
  const filter = { sources: ["ashby"], country: "united states", industry: "computer software" };
  assert.equal(
    catalogBoards({ ...filter }).boards.some((b) => b.token === "second-nature"),
    false,
  );
  const page = catalogBoards({ ...filter, offset: 450 });
  assert.equal(
    page.boards.some((b) => b.token === "second-nature"),
    true,
  );
  assert.ok(page.total > 500, `expected a slice of several hundred boards, got ${page.total}`);
});

test("a later page is never complete, even when the whole slice fits on one page", () => {
  // Kills the `offset === 0` → true survivor: without it, a caller paging past
  // the start is told it has seen everything.
  const out = catalogBoards({ limit: 50, offset: 1 }, FIXTURE);
  assert.equal(out.complete, false);
  assert.equal(out.boards.length, FIXTURE.length - 1);
});

test("repeated trailing slashes are still not a difference worth storing a URL over", () => {
  // Kills the /\/+$/ → /\/$/ survivor.
  assert.equal(
    rowFromDataset({ name: "Acme", ats: "ashbyhq", slug: "acme", career_url: "https://jobs.ashbyhq.com/acme//" })
      ?.career_url,
    undefined,
  );
});

test("filter values are matched with their internal whitespace collapsed", () => {
  // Kills the /\s+/g → /\s/g survivor in the filter normaliser.
  assert.equal(catalogBoards({ country: "united  states" }, FIXTURE).total, 4);
  assert.equal(catalogBoards({ industry: "computer   software" }, FIXTURE).total, 3);
});

test("the shipped catalog reports its own age, so a caller can weigh it", () => {
  // A hint index that cannot say how old it is invites being trusted as
  // current. The export date is the one honest thing it can offer.
  const meta = catalogMeta();
  assert.equal(meta.version, "v1");
  assert.ok(meta.rows > 50_000);
  assert.ok(
    meta.generated_at && !Number.isNaN(Date.parse(meta.generated_at)),
    `bad generated_at: ${meta.generated_at}`,
  );
  assert.match(meta.source_dataset ?? "", /companies\.parquet/);
});

test("the catalog counts the boards it taught itself apart from the shipped ones", () => {
  // "91,431 boards, 3 of them learned here" is a different claim from "91,434",
  // because the export date says nothing about the three.
  const meta = catalogMeta();
  assert.equal(typeof meta.learned, "number");
  assert.ok(meta.learned! >= 0);
  assert.ok(meta.rows >= meta.learned!);
});

test("an in-memory catalog reports no age rather than borrowing the shipped one", () => {
  assert.deepEqual(catalogMeta(FIXTURE), { version: "unversioned", rows: FIXTURE.length });
});

// ---------------------------------------------------------------------------
// The export gate: a board that cannot be addressed must not ship
// ---------------------------------------------------------------------------

test("a row whose token cannot address its own board is rejected", () => {
  // The audit that found 11,687 such rows was a one-off. This makes it a gate,
  // so the same class of loss cannot arrive again unnoticed.
  const good: CatalogRow = {
    source: "ashby",
    token: "second-nature",
    name: "Second Nature",
    industry: "",
    country: "",
  };
  const bad: CatalogRow = { source: "paylocity", token: "ADC-Therapeutics", name: "ADC", industry: "", country: "" };
  const { kept, rejected } = gateCatalog([good, bad], boardFromUrl);
  assert.deepEqual(kept, [good]);
  assert.deepEqual(
    rejected.map((r) => r.row.token),
    ["ADC-Therapeutics"],
  );
  assert.match(rejected[0]!.reason, /address/i);
});

test("the gate reports what it dropped, grouped so a maintainer can act", () => {
  const rows: CatalogRow[] = [
    { source: "paylocity", token: "Name-One", name: "", industry: "", country: "" },
    { source: "paylocity", token: "Name-Two", name: "", industry: "", country: "" },
    { source: "oracle", token: "stub", name: "", industry: "", country: "" },
  ];
  const { rejected } = gateCatalog(rows, boardFromUrl);
  const bySource = new Map<string, number>();
  for (const r of rejected) bySource.set(r.row.source, (bySource.get(r.row.source) ?? 0) + 1);
  assert.equal(bySource.get("paylocity"), 2);
  assert.equal(bySource.get("oracle"), 1);
});

test("a board that leaked in from a test run is rejected, with the reason", () => {
  const fixture: CatalogRow = {
    source: "ashby",
    token: "deadline-victim-1789402361369",
    name: "",
    industry: "",
    country: "",
  };
  const real: CatalogRow = { source: "ashby", token: "brightwave", name: "", industry: "", country: "" };
  const { kept, rejected } = gateCatalog([fixture, real], boardFromUrl);
  assert.deepEqual(kept, [real]);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0]!.reason, /test fixture/);
});

test("a fixture board is recognised in any capitals or with stray spaces, and the same token on another platform is not", () => {
  assert.equal(isFixtureBoard("ashby", "ACME"), true);
  assert.equal(isFixtureBoard("ashby", " acme "), true);
  assert.equal(isFixtureBoard("zoho", "ZZFixtureIndia:IN"), true);
  assert.equal(isFixtureBoard("greenhouse", "acme"), false, "greenhouse:acme is a real board");
  assert.equal(isFixtureBoard("ashby", "acme-labs"), false);
  const rows: CatalogRow[] = ["Acme", " acme", "ACME "].map((token) => ({
    source: "ashby",
    token,
    name: "",
    industry: "",
    country: "",
  }));
  const { kept, rejected } = gateCatalog(rows, boardFromUrl);
  assert.deepEqual(kept, []);
  assert.equal(rejected.length, 3);
});

test("the shipped list carries no board that leaked in from a test run, in any capitals", () => {
  const leaked = shippedCatalog().filter((row) => isFixtureBoard(row.source, row.token));
  assert.deepEqual(
    leaked.map((row) => `${row.source}:${row.token}`),
    [],
  );
});

test("a row carrying its own career_url is judged by that URL", () => {
  // A white-label host cannot be derived from a token, and is not a defect.
  const row: CatalogRow = {
    source: "zoho",
    token: "careers.facctum.com",
    name: "Facctum",
    industry: "",
    country: "",
  };
  assert.deepEqual(gateCatalog([row], boardFromUrl).kept, [row]);
});

test("the gate passes every source it knows, given a well-formed token", () => {
  const rows: CatalogRow[] = [
    { source: "greenhouse", token: "brightwave", name: "", industry: "", country: "" },
    { source: "lever", token: "brightwave", name: "", industry: "", country: "" },
    { source: "workday", token: "acme.wd1/careers", name: "", industry: "", country: "" },
    { source: "zoho", token: "acme:in", name: "", industry: "", country: "" },
    { source: "ultipro", token: "ACME1000/6bd3d301-045d-403b-a42f-c23b64fa8249", name: "", industry: "", country: "" },
  ];
  assert.deepEqual(gateCatalog(rows, boardFromUrl).kept.length, rows.length);
});

test("jobvite's bare job path is not a company board", () => {
  const row: CatalogRow = { source: "jobvite", token: "job", name: "", industry: "", country: "" };
  const { kept, rejected } = gateCatalog([row], boardFromUrl);
  assert.deepEqual(kept, []);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0]!.reason, /address/i);
});

// ---------------------------------------------------------------------------
// Filtering on a field a third of the catalog does not have
// ---------------------------------------------------------------------------

test("a filter excludes boards whose industry is unknown, and says how many", () => {
  // A third of the catalog — every board imported from a board list rather
  // than the dataset — records no industry at all. Filtering silently drops
  // them, which is how a sweep of Teamtailor and Recruitee found zero boards
  // when those platforms have 2,698.
  const unclassified: CatalogRow = { source: "teamtailor", token: "acme", name: "Acme", industry: "", country: "" };
  const out = catalogBoards({ industry: "internet" }, [...FIXTURE, unclassified]);
  assert.equal(
    out.boards.some((b) => b.token === "acme"),
    false,
  );
  assert.ok(
    out.warnings.some((w) => /1 board\(s\)/.test(w) && /industry/i.test(w)),
    `expected a warning naming the exclusion, got ${JSON.stringify(out.warnings)}`,
  );
});

test("unclassified boards can be kept, for a caller that wants reach over precision", () => {
  const unclassified: CatalogRow = { source: "teamtailor", token: "acme", name: "Acme", industry: "", country: "" };
  const out = catalogBoards({ industry: "internet", include_unclassified: true }, [...FIXTURE, unclassified]);
  assert.equal(
    out.boards.some((b) => b.token === "acme"),
    true,
  );
  // The trap it must not fall into: keeping a board whose industry is known
  // and different.
  assert.equal(
    out.boards.some((b) => b.token === "healthco"),
    false,
  );
});

test("the same holds for country, which a third of the catalog also lacks", () => {
  const unclassified: CatalogRow = { source: "teamtailor", token: "acme", name: "Acme", industry: "", country: "" };
  assert.equal(catalogBoards({ country: "united states", include_unclassified: true }, [unclassified]).total, 1);
  assert.equal(catalogBoards({ country: "united states" }, [unclassified]).total, 0);
});

test("a filter that excludes nothing says nothing about exclusions", () => {
  const out = catalogBoards({ industry: "computer software" }, FIXTURE);
  assert.equal(
    out.warnings.some((w) => /no industry recorded/i.test(w)),
    false,
  );
});

// ---------------------------------------------------------------------------
// A board learned mid-session is part of the catalog from that moment
// ---------------------------------------------------------------------------

test("a test fixture already in a learned-boards file is not merged into the catalog", () => {
  // Installs that ran tests against their real learned-boards file (#138) still hold these rows; reading them would spend a request per sweep on a board that is not there.
  const path = join(tempDir("bjs-fixture-"), "learned.jsonl");
  resetLearnedCache();
  resetCatalogCache();
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    recordLearnedBoards(
      [
        { source: "ashby", token: "deadline-victim-1789402361369", name: "Deadline Victim" },
        { source: "ashby", token: "Deadline-Victim-1789404716037", name: "Deadline Victim" },
        { source: "workday", token: "gsk.wd5/GSKFutureTalent", name: "GSK" },
      ],
      { path },
    );
    const tokens = new Set(loadCatalog().map((r) => r.token));
    assert.equal(tokens.has("deadline-victim-1789402361369"), false, "the fixture is left out");
    assert.equal(tokens.has("Deadline-Victim-1789404716037"), false, "in any capitals");
    assert.equal(tokens.has("gsk.wd5/GSKFutureTalent"), true, "a real learned board is still merged");
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

test("a board learned after the catalog was loaded is still in the catalog", () => {
  // The flow this breaks otherwise: discover_bluesky finds boards, and then
  // catalog_boards in the same session cannot see them, because the catalog
  // merged the learned list once at load and memoised the result. Every
  // discovery tool is worthless to the run that used it.
  const path = join(tempDir("bjs-live-"), "learned.jsonl");
  resetLearnedCache();
  resetCatalogCache();
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    const before = loadCatalog().length;
    recordLearnedBoards([{ source: "workday", token: "gsk.wd5/GSKFutureTalent", name: "GSK" }], { path });
    const after = loadCatalog();
    assert.equal(after.length, before + 1, "the catalog grew by the board just learned");
    assert.ok(after.some((r) => r.token === "gsk.wd5/GSKFutureTalent"));
    // The dataset already knows a GSK board, so the name now matches two —
    // which is right: they are two boards, and the caller chooses.
    assert.ok(
      lookupByName("GSK", after).some((r) => r.token === "gsk.wd5/GSKFutureTalent"),
      "the board just learned is findable by name",
    );
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

test("learning a board already in the catalog does not duplicate it", () => {
  const path = join(tempDir("bjs-live-"), "learned.jsonl");
  resetLearnedCache();
  resetCatalogCache();
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    const before = loadCatalog();
    const existing = before.find((r) => r.source === "ashby")!;
    recordLearnedBoards([{ source: existing.source, token: existing.token }], { path });
    assert.equal(loadCatalog().length, before.length);
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

test("the shipped catalog is readable apart from what this run has learned", () => {
  // Contributing means offering boards the *export* lacks. Comparing against
  // the merged catalog compares the learned boards against themselves, and
  // there is never anything to contribute.
  const path = join(tempDir("bjs-ship-"), "learned.jsonl");
  resetLearnedCache();
  resetCatalogCache();
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    const shippedBefore = shippedCatalog().length;
    recordLearnedBoards([{ source: "zoho", token: "brand-new-board", name: "New" }], { path });
    assert.equal(loadCatalog().length, shippedBefore + 1, "the merged catalog grew");
    assert.equal(shippedCatalog().length, shippedBefore, "the shipped one did not");
    assert.equal(
      shippedCatalog().some((r) => r.token === "brand-new-board"),
      false,
    );
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

/**
 * Rows imported from a board list rather than the company dataset carry the
 * token as their name, so Wedgewood Pharmacy's Greenhouse board is stored as
 * "wedgewoodpharmacy". Matching word-for-word, the company's real name never
 * matches its own row — and catalog_boards answers "The catalog does not know
 * \"Wedgewood Pharmacy\"" about a board it is holding, which is a false
 * negative in the tool's own words. Found during the 2026-08-26 validation run,
 * checking a QA posting the run had missed.
 */
test("a company whose catalog row is named by its token is still found by its real name", () => {
  const catalog: CatalogRow[] = [
    { source: "greenhouse", token: "wedgewoodpharmacy", name: "wedgewoodpharmacy", industry: "", country: "" },
    { source: "greenhouse", token: "acme", name: "Acme, Inc.", industry: "", country: "" },
  ];

  assert.deepEqual(
    lookupByName("Wedgewood Pharmacy", catalog).map((r) => r.token),
    ["wedgewoodpharmacy"],
  );
  // Spacing and case in the query must not matter either.
  assert.equal(lookupByName("wedgewood pharmacy", catalog).length, 1);
  assert.equal(lookupByName("WedgewoodPharmacy", catalog).length, 1);
  // Properly named rows keep working, and a wrong name still misses.
  assert.equal(lookupByName("Acme", catalog).length, 1);
  assert.equal(lookupByName("Wedgewood Golf", catalog).length, 0);
});

// ---------------------------------------------------------------------------
// Mutation-driven. Stryker on catalog.ts left 83 mutants alive at 77.38%; these
// are the survivors that guard behaviour rather than wording. The first one is
// the flag this whole branch exists because of.
// ---------------------------------------------------------------------------

test("include_unclassified defaults to off, and the default is what filters", () => {
  // Kills `filter.include_unclassified ?? false` -> `?? true`. Flipped, a
  // filtered slice silently keeps every unclassified board and the flag becomes
  // decorative — which is the opposite of the bug it was added to fix, and just
  // as invisible.
  const rows: CatalogRow[] = [
    { source: "greenhouse", token: "classified", name: "A", industry: "computer software", country: "united states" },
    { source: "greenhouse", token: "unclassified", name: "B", industry: "", country: "" },
  ];
  const off = catalogBoards({ industry: "computer software", limit: 0 }, rows);
  assert.deepEqual(
    off.boards.map((b) => b.token),
    ["classified"],
    "by default an industry filter drops what carries no industry",
  );

  const on = catalogBoards({ industry: "computer software", include_unclassified: true, limit: 0 }, rows);
  assert.deepEqual(
    on.boards.map((b) => b.token).sort(),
    ["classified", "unclassified"],
    "and the flag is what keeps it",
  );

  // catalogSlice is a second copy of this default, on the path a sweep takes.
  // The first version of this test only covered catalogBoards, so the slice's
  // own `?? false` survived being flipped — the same defect on the same flag,
  // one function along.
  assert.deepEqual(
    catalogSlice({ industry: "computer software" }, rows).map((b) => b.token),
    ["classified"],
    "the slice defaults the same way",
  );
  assert.deepEqual(
    catalogSlice({ industry: "computer software", include_unclassified: true }, rows)
      .map((b) => b.token)
      .sort(),
    ["classified", "unclassified"],
    "and honours the flag the same way",
  );
});

test("the unclassified count reports what was dropped, not how many were kept", () => {
  // Kills the `unclassified++` update operator: a decrement or a no-op leaves
  // the warning claiming nothing was discarded while rows went missing.
  const rows: CatalogRow[] = [
    { source: "greenhouse", token: "a", name: "A", industry: "computer software", country: "united states" },
    { source: "greenhouse", token: "b", name: "B", industry: "", country: "" },
    { source: "greenhouse", token: "c", name: "C", industry: "", country: "" },
  ];
  const out = catalogBoards({ industry: "computer software", limit: 0 }, rows);
  const warning = out.warnings.find((w) => w.includes("include_unclassified"));
  assert.ok(warning, "dropping unclassified rows is said out loud");
  // Anchored at the start and sign-sensitive. `/\b2\b/` was the first attempt
  // and it matched "-2" perfectly happily, so a decrementing counter survived.
  assert.match(warning!, /^2 board\(s\) were excluded/, "the count is 2, not -2 and not 0");
});

test("a decoded catalog must have the field order it was encoded with", () => {
  // Kills the field-order check being forced true/false. Silently accepting a
  // different order would map tokens into names for every row in the file.
  const good = encodeCatalog([{ source: "greenhouse", token: "t", name: "N", industry: "i", country: "c" }], {
    version: "v1",
  });
  assert.equal(decodeCatalog(good).rows[0]!.token, "t");

  assert.throws(
    () => decodeCatalog({ ...good, fields: ["token", "source", "name", "industry", "country", "career_url"] }),
    /field order/,
    "a reordered header is refused rather than misread",
  );
  assert.throws(
    () => decodeCatalog({ ...good, fields: ["source", "token"] }),
    /field order/,
    "and so is a truncated one",
  );
});

test("a Zoho token carries its region, and a bare one defaults to .com", () => {
  // Kills `at < 0` -> `at <= 0` on both lines. A token whose colon sits at
  // index 0 is malformed either way, but the mutant also mis-splits it and
  // builds a URL to a host that does not exist.
  assert.equal(
    careerUrl({ source: "zoho", token: "acme", name: "", industry: "", country: "" }),
    "https://acme.zohorecruit.com/jobs/Careers",
    "no region means .com",
  );
  assert.equal(
    careerUrl({ source: "zoho", token: "acme:eu", name: "", industry: "", country: "" }),
    "https://acme.zohorecruit.eu/jobs/Careers",
    "the part after the colon is the region",
  );
  assert.equal(
    careerUrl({ source: "zoho", token: "acme:com.au", name: "", industry: "", country: "" }),
    "https://acme.zohorecruit.com.au/jobs/Careers",
    "a multi-part region survives intact",
  );
});

test("a careers URL only overrides the slug on the same platform", () => {
  // Kills the two conditionals in the gate. Adopting a token across platforms
  // would repoint a company at somebody else's postings, and the slug is
  // already known to be unreliable — an export audit found 11,687 rows whose
  // slug reached nothing.
  const resolve = (url: string) =>
    url.includes("greenhouse")
      ? { source: "greenhouse" as const, token: "realtoken" }
      : url.includes("lever")
        ? { source: "lever" as const, token: "elsewhere" }
        : null;

  const corrected = rowFromDataset(
    {
      ats: "greenhouse",
      slug: "wrongslug",
      name: "Acme",
      industry: "",
      country: "",
      career_url: "https://job-boards.greenhouse.io/realtoken",
    } as never,
    resolve,
  );
  assert.equal(corrected!.token, "realtoken", "the same platform corrects the slug");

  const crossed = rowFromDataset(
    {
      ats: "greenhouse",
      slug: "keptslug",
      name: "Acme",
      industry: "",
      country: "",
      career_url: "https://jobs.lever.co/elsewhere",
    } as never,
    resolve,
  );
  assert.equal(crossed!.token, "keptslug", "a different platform is a second board, not a correction");
  assert.equal(crossed!.career_url, "https://jobs.lever.co/elsewhere", "and is kept as the career URL");
});

/** The shipped list holds access-garage-doors-ltd-3jdiy4yc; a learned file from before it was folded, or a new sighting of the code, must not put 3JDIY4yc back beside it. */
test("a learned GoHire code whose full address ships is not merged back as a second board", () => {
  const dir = tempDir("bjs-gohire-");
  const path = join(dir, "learned.jsonl");
  resetLearnedCache();
  resetCatalogCache();
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    const shipped = loadCatalog().find((r) => r.source === "gohire" && r.token === "access-garage-doors-ltd-3jdiy4yc");
    assert.ok(shipped, "the full address ships");
    const at = new Date().toISOString();
    // A legacy file, written before the fold, holds the code as its own board.
    writeFileSync(
      path,
      `${JSON.stringify({ source: "gohire", token: "3JDIY4yc", name: "Access Garage Doors", first_seen: at, last_seen: at })}\n`,
    );
    resetLearnedCache();
    resetCatalogCache();
    const codes = () => loadCatalog().filter((r) => r.source === "gohire" && /3jdiy4yc$/i.test(r.token));
    assert.deepEqual(
      codes().map((r) => r.token),
      ["access-garage-doors-ltd-3jdiy4yc"],
    );
    // A new sighting of the code after the list is loaded is not appended either.
    recordLearnedBoards([{ source: "gohire", token: "3jdiy4yc", name: "Access Garage Doors" }], { path });
    assert.deepEqual(
      codes().map((r) => r.token),
      ["access-garage-doors-ltd-3jdiy4yc"],
    );
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

/** A GoHire board the list does not ship, learned as its code and then its full address, stays one board after a restart and keeps the address. */
test("a learned-only GoHire board seen in both forms reloads as one board under its full address", () => {
  const dir = tempDir("bjs-gohire-");
  const path = join(dir, "learned.jsonl");
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  try {
    const at = new Date().toISOString();
    writeFileSync(
      path,
      [
        { source: "gohire", token: "Zq9xK2wP", name: "Zq Testco", first_seen: at, last_seen: at },
        { source: "gohire", token: "zq-testco-zq9xk2wp", name: "Zq Testco", first_seen: at, last_seen: at },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    resetLearnedCache();
    resetCatalogCache();
    const forms = () =>
      loadCatalog()
        .filter((r) => r.source === "gohire" && /zq9xk2wp$/i.test(r.token))
        .map((r) => r.token);
    assert.deepEqual(forms(), ["zq-testco-zq9xk2wp"]);
    resetLearnedCache();
    resetCatalogCache();
    assert.deepEqual(forms(), ["zq-testco-zq9xk2wp"], "and again after the caches reset");
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});

/** A bare GoHire code learned first and its full address learned later in the same run is upgraded at once, not only after a restart. */
test("a GoHire full address learned after its bare code replaces the code in the loaded list", () => {
  const dir = tempDir("bjs-gohire-");
  const path = join(dir, "learned.jsonl");
  const priorLearned = process.env.BJS_LEARNED_BOARDS;
  process.env.BJS_LEARNED_BOARDS = path;
  resetLearnedCache();
  resetCatalogCache();
  try {
    const forms = () =>
      loadCatalog()
        .filter((r) => r.source === "gohire" && /aaaabbbb$/i.test(r.token))
        .map((r) => r.token);
    recordLearnedBoards([{ source: "gohire", token: "AAAAbbbb", name: "Aa Testco" }], { path });
    assert.deepEqual(forms(), ["AAAAbbbb"]);
    assert.equal(catalogName("gohire", "AAAAbbbb"), "Aa Testco");
    recordLearnedBoards([{ source: "gohire", token: "aa-testco-aaaabbbb", name: "Aa Testco" }], { path });
    assert.deepEqual(forms(), ["aa-testco-aaaabbbb"]);
    // The row was replaced in place, so the list's length did not change; the employer's name is still found by the new address.
    assert.equal(catalogName("gohire", "aa-testco-aaaabbbb"), "Aa Testco");
  } finally {
    if (priorLearned === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = priorLearned;
    resetCatalogCache();
    resetLearnedCache();
  }
});
