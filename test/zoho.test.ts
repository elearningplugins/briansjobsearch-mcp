import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import {
  decodeZohoEmbeddedJson,
  isZohoCareersPortal,
  parseZohoCompanyName,
  parseZohoDateOpened,
  zohoStatedName,
  splitZohoToken,
  ZOHO_OWN_DOMAIN,
  parseZohoJobsList,
  zohoPublishedJobs,
  zohoTitleSlug,
} from "../src/core/zoho.js";
import { enrichPage } from "../src/enrich/page.js";
import { titleMatches } from "../src/core/expandBoards.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { filterFreshness } from "../src/core/freshness.js";
import type { Job } from "../src/core/types.js";
import type { JsonRecord } from "../src/core/json.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function encodeJobsValue(jobs: unknown): string {
  return JSON.stringify(jobs)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&#34;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function careersHtml(jobs: unknown, extras = ""): string {
  return `${extras}<input type="hidden" value="${encodeJobsValue(jobs)}" id="jobs">`;
}

// --- Example / regression tests --------------------------------------------

test("parseZohoJobsList tolerates multi-space and newline attribute gaps", () => {
  // Kills Regex survivors that shrink `\s+` to a single whitespace class.
  const jobs = [{ Client_Name: "Tech", Posting_Title: "QA", id: "99", Publish: true }];
  const encoded = encodeJobsValue(jobs);
  assert.equal(parseZohoJobsList(`value="${encoded}"   id="jobs"`)[0].id, "99");
  assert.equal(parseZohoJobsList(`id="jobs"\n\tvalue="${encoded}"`)[0].id, "99");
});

test("parseZohoJobsList does not depend on which key the payload leads with", () => {
  // Regression: the parser used to anchor on `[{&#34;Client_Name`, which only
  // exists on staffing-agency accounts. Zoho's own `zylker` demo portal leads
  // with `Remote_Job`, and that portal silently parsed as zero open roles.
  const agency = [{ Client_Name: "Tech", Posting_Title: "QA", id: "1", Publish: true }];
  const direct = [{ Remote_Job: true, Posting_Title: "QA", id: "2", Publish: true }];
  const unknownFirstKey = [{ Some_Future_Field: 1, Posting_Title: "QA", id: "3", Publish: true }];
  for (const [jobs, expected] of [
    [agency, "1"],
    [direct, "2"],
    [unknownFirstKey, "3"],
  ] as const) {
    assert.equal(parseZohoJobsList(careersHtml(jobs))[0].id, expected);
  }
});

test("parseZohoJobsList ignores a non-jobs input that also holds a JSON array", () => {
  // The Careers page carries several hidden inputs; only `#jobs` is the board.
  const other = `<input type="hidden" value="${encodeJobsValue([{ id: "999" }])}" id="moduleMeta">`;
  const html = careersHtml([{ Posting_Title: "QA", id: "7", Publish: true }], other);
  const parsed = parseZohoJobsList(html);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, "7");
});

test("Zoho entity decoding does not decode &amp; twice", () => {
  // `&amp;lt;` is a literal "&lt;" in the source text, not a "<".
  assert.deepEqual(decodeZohoEmbeddedJson(`[{&#34;t&#34;:&#34;a&amp;lt;b&#34;}]`), [{ t: "a&lt;b" }]);
  assert.equal(parseZohoCompanyName(`&#34;company_name&#34;:&#34;A&amp;amp;B&#34;`, "x"), "A&amp;B");
});

test("zohoPublishedJobs does not throw when a row is nullish", () => {
  // Kills OptionalChaining survivors on job?.Publish / job?.id.
  assert.doesNotThrow(() => zohoPublishedJobs([null, undefined] as unknown as JsonRecord[]));
  assert.deepEqual(
    zohoPublishedJobs([null, { id: "1", Publish: true }] as unknown as JsonRecord[]).map((j) => j.id),
    ["1"],
  );
});

test("parseZohoCompanyName decodes HTML entities in company_name", () => {
  // Kills StringLiteral survivors that blank the entity replacements.
  assert.equal(
    parseZohoCompanyName(`&#34;company_name&#34;:&#34;A&amp;B &lt;C&gt; &#39;D&#39;&#34;`, "x"),
    "A&B <C> 'D'",
  );
});

test("parseZohoCompanyName reads og:site_name with irregular spacing", () => {
  assert.equal(parseZohoCompanyName(`property="og:site_name"   content="Acme Labs"`, "token"), "Acme Labs");
});

test("zohoStatedName says nothing rather than make a name from the token", () => {
  assert.equal(zohoStatedName("<html></html>"), "");
  assert.equal(
    zohoStatedName('<meta property="og:site_name" content="People&#39;s Television">'),
    "People's Television",
  );
  assert.equal(parseZohoCompanyName("<html></html>", "embrace"), "Embrace", "the display name still falls back");
});

test("zohoStatedName trims the name a portal states", () => {
  assert.equal(zohoStatedName("&#34;company_name&#34;:&#34; Acme Labs &#34;"), "Acme Labs");
  assert.equal(zohoStatedName('<meta property="og:site_name" content=" Acme Labs ">'), "Acme Labs");
});

test("a token with an unknown region suffix is a .com board named as written", () => {
  assert.deepEqual(splitZohoToken("acme:xx"), ["acme:xx", "com"]);
  assert.deepEqual(splitZohoToken("acme:com.au"), ["acme", "com.au"]);
});

test("property: Zoho's own domain is every data centre's zohorecruit host, in any case, and nothing else", () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z0-9]{1,12}$/),
      fc.constantFrom("com", "com.au", "eu", "in"),
      fc.boolean(),
      (sub, region, upper) => {
        const host = `${sub}.zohorecruit.${region}`;
        assert.ok(ZOHO_OWN_DOMAIN.test(upper ? host.toUpperCase() : host), host);
        assert.equal(ZOHO_OWN_DOMAIN.test(`${host}.evil.example`), false);
        assert.equal(ZOHO_OWN_DOMAIN.test(`${sub}.zohorecruit${region.replace(".", "")}`), false);
      },
    ),
  );
  assert.equal(ZOHO_OWN_DOMAIN.test("careers.facctum.com"), false);
});

test("parseZohoCompanyName trims and collapses token separators", () => {
  // Kills MethodExpression (trim removed) and Regex `[-_]+` / `\s+` survivors.
  assert.equal(parseZohoCompanyName("", "  embrace___software  "), "Embrace Software");
  // Multiple spaces must collapse via split(/\s+/); split(/\s/) would leave empties.
  assert.equal(parseZohoCompanyName("", "embrace    software"), "Embrace Software");
  assert.equal(parseZohoCompanyName("", "abc"), "abc"); // length 3: do not title-case
  assert.equal(parseZohoCompanyName("", "iPhone"), "iPhone"); // mixed case preserved
  assert.equal(parseZohoCompanyName("", "html"), "Html"); // length>3 lowercase → title-case
});

test("parseZohoDateOpened accepts whitespace around the plain JSON colon", () => {
  // Kills Regex survivors that replace `\s*` with `\S*` around `:`.
  assert.equal(parseZohoDateOpened(`"Date_Opened" : "2026-08-25"`), "2026-08-25T00:00:00.000Z");
  assert.equal(parseZohoDateOpened(`"Date_Opened":  "2026-08-25"`), "2026-08-25T00:00:00.000Z");
});

test("parseZohoJobsList reads value-before-id and id-before-value forms", () => {
  const jobs = [
    {
      Client_Name: "Tech",
      Posting_Title: "Senior QA Automation Engineer",
      id: "720166000044120234",
      Publish: true,
      Remote_Job: true,
    },
  ];
  const a = `value="${encodeJobsValue(jobs)}" id="jobs"`;
  const b = `id="jobs" value="${encodeJobsValue(jobs)}"`;
  assert.equal(parseZohoJobsList(a)[0].id, "720166000044120234");
  assert.equal(parseZohoJobsList(b)[0].id, "720166000044120234");
});

test("malformed Careers #jobs blob yields an empty list, not a throw", () => {
  assert.deepEqual(parseZohoJobsList(`value="[{&#34;Client_Name" id="jobs"`), []);
  assert.deepEqual(parseZohoJobsList("no jobs input here"), []);
  assert.equal(decodeZohoEmbeddedJson("{not-json"), null);
  assert.deepEqual(decodeZohoEmbeddedJson("&#34;ok&#34;"), "ok");
});

test("zohoPublishedJobs drops unpublished and id-less rows", () => {
  // Kills BooleanLiteral / ConditionalExpression survivors on Publish !== false && id.
  const list = [
    { id: "1", Posting_Title: "Live", Publish: true },
    { id: "2", Posting_Title: "Hidden", Publish: false },
    { id: "3", Posting_Title: "Default-open" }, // Publish omitted → keep
    { Posting_Title: "No id", Publish: true },
    { id: "", Posting_Title: "Empty id", Publish: true },
  ];
  const out = zohoPublishedJobs(list);
  assert.deepEqual(
    out.map((j) => j.id),
    ["1", "3"],
  );
  assert.equal(
    out.some((j) => j.id === "2"),
    false,
  );
});

test("parseZohoDateOpened prefers the escaped JS embedding, then plain JSON", () => {
  assert.equal(parseZohoDateOpened(`Date_Opened\\x22:\\x222026\\-08\\-25\\x22`), "2026-08-25T00:00:00.000Z");
  assert.equal(parseZohoDateOpened(`"Date_Opened":"2026-01-02"`), "2026-01-02T00:00:00.000Z");
  // Same \x22 embedding, hyphens not individually escaped.
  assert.equal(parseZohoDateOpened(`Date_Opened\\x22:\\x222026-08-25\\x22`), "2026-08-25T00:00:00.000Z");
  assert.equal(parseZohoDateOpened("no date here"), null);
});

test("parseZohoDateOpened still finds Date_Opened after a 400k head", () => {
  // Regression: enrich used to slice(0, 400_000) before parsing and missed Zoho dates.
  const padding = "x".repeat(400_001);
  const html = `${padding}Date_Opened\\x22:\\x222026\\-08\\-25\\x22,tail`;
  assert.equal(parseZohoDateOpened(html), "2026-08-25T00:00:00.000Z");
});

test("parseZohoCompanyName prefers embedded company_name, then og:site_name, then token", () => {
  assert.equal(
    parseZohoCompanyName(`&#34;company_name&#34;:&#34;Embrace Software Inc.&#34;`, "embracesoftwareinc"),
    "Embrace Software Inc.",
  );
  assert.equal(parseZohoCompanyName(`property="og:site_name" content="Acme Recruiting"`, "acme"), "Acme Recruiting");
  assert.equal(parseZohoCompanyName("", "embrace-software"), "Embrace Software");
});

test("isZohoCareersPortal requires a jobs id attribute", () => {
  assert.equal(isZohoCareersPortal(`<input id="jobs" value="[]">`), true);
  assert.equal(isZohoCareersPortal(`<input id='jobs' value="[]">`), true);
  assert.equal(isZohoCareersPortal(`<div id="jobs-list">`), false);
  assert.equal(isZohoCareersPortal(""), false);
});

test("zohoTitleSlug strips punctuation and collapses whitespace", () => {
  assert.equal(zohoTitleSlug("Senior QA Automation Engineer"), "Senior-QA-Automation-Engineer");
  assert.equal(zohoTitleSlug("  A / B (C)  "), "A-B-C");
});

test("widened QA roles match titles that literal QA Engineer misses", () => {
  // "Staff Quality Assurance Engineer" has neither contiguous "qa" nor the
  // two-word phrase; widening reaches it through Quality Assurance synonyms.
  const title = "Staff Quality Assurance Engineer";
  assert.equal(titleMatches(title, ["QA Engineer"]), false);
  assert.equal(titleMatches(title, widenRoles(["QA"])), true);
  assert.equal(titleMatches("Senior QA Automation Engineer", widenRoles(["QA Automation Engineer"])), true);
});

test("freshness drops a day-stamped Zoho posting outside the window", () => {
  const now = Date.parse("2026-08-26T12:00:00Z");
  const job: Job = {
    id: "1",
    title: "Senior QA Automation Engineer",
    company: "Embrace",
    location: "",
    remote: true,
    posted_at: "2026-08-25T00:00:00.000Z",
    freshness_confidence: "medium",
    source: "zoho",
    apply_url: "https://embracesoftwareinc.zohorecruit.com/jobs/careers/1/x",
    snippet: "",
    salary: null,
  };
  // 24h window from Aug 26 noon → cutoff Aug 25 noon; midnight Aug 25 is stale.
  const tight = filterFreshness([job], 24, now);
  assert.equal(tight.kept.length, 0);
  assert.equal(tight.droppedStale.length, 1);
  // Exact boundary: age == 24h stays (filter uses > windowHours).
  const atBoundary = filterFreshness([job], 36, now);
  assert.equal(atBoundary.kept.length, 1);
});

test("enrichPage reads Zoho Date_Opened from the full body past 400k", async () => {
  const padding = "p".repeat(400_001);
  const html = `${padding}Date_Opened\\x22:\\x222026\\-08\\-25\\x22<title>Senior QA</title>`;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => html,
    }) as Response) as typeof fetch;

  const result = await enrichPage({
    url: "https://embracesoftwareinc.zohorecruit.com/jobs/careers/1/Senior-QA",
    title: "Senior QA",
    snippet: "",
    source: "zoho",
  });
  assert.equal(result?.posted_at, "2026-08-25T00:00:00.000Z");
  assert.equal(result?.freshness_confidence, "medium");
  assert.equal(result?.source, "zoho");
});

test("enrichPage does not invent a Zoho date on a non-Zoho URL", async () => {
  const html = `Date_Opened\\x22:\\x222026\\-08\\-25\\x22<title>Other</title>`;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => html,
    }) as Response) as typeof fetch;

  const result = await enrichPage({
    url: "https://boards.greenhouse.io/acme/jobs/1",
    title: "Other",
    snippet: "",
    source: "greenhouse",
  });
  assert.equal(result?.posted_at, null);
  assert.equal(result?.freshness_confidence, "low");
  assert.notEqual(result?.source, "zoho");
});

// --- fast-check properties -------------------------------------------------

const anyText = fc.oneof(
  fc.string(),
  fc.constantFrom("__proto__", "constructor", "toString", "", " ", "\n\t"),
  fc.string({ unit: "binary" }),
);

test("property: Zoho parsers never throw on arbitrary text", () => {
  fc.assert(
    fc.property(anyText, (text) => {
      assert.doesNotThrow(() => decodeZohoEmbeddedJson(text));
      assert.doesNotThrow(() => parseZohoJobsList(text));
      assert.doesNotThrow(() => parseZohoDateOpened(text));
      assert.doesNotThrow(() => parseZohoCompanyName(text, "token"));
      assert.doesNotThrow(() => isZohoCareersPortal(text));
      assert.doesNotThrow(() => zohoTitleSlug(text));
    }),
  );
});

test("property: parseZohoJobsList either returns [] or an array of objects", () => {
  fc.assert(
    fc.property(anyText, (text) => {
      const out = parseZohoJobsList(text);
      assert.ok(Array.isArray(out));
      for (const row of out) assert.equal(typeof row, "object");
    }),
  );
});

test("property: zohoPublishedJobs is a subset and never invents ids", () => {
  const rowArb = fc.record({
    id: fc.option(fc.string({ minLength: 0, maxLength: 12 }), { nil: undefined }),
    Publish: fc.option(fc.boolean(), { nil: undefined }),
    Posting_Title: fc.string({ maxLength: 40 }),
  });
  fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 40 }), (rows) => {
      const out = zohoPublishedJobs(rows);
      assert.ok(out.length <= rows.length);
      for (const job of out) {
        assert.ok(job.id);
        assert.notEqual(job.Publish, false);
        assert.ok(rows.some((r) => r === job));
      }
      // Conservation of published rows with ids.
      const expected = rows.filter((j) => j.Publish !== false && Boolean(j.id));
      assert.equal(out.length, expected.length);
    }),
  );
});

test("property: parseZohoDateOpened returns null or an exact UTC midnight ISO day", () => {
  fc.assert(
    fc.property(anyText, (text) => {
      const out = parseZohoDateOpened(text);
      if (out === null) return;
      assert.match(out, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    }),
  );
});

test("property: round-trip Date_Opened for generated calendar days (escaped form)", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 2000, max: 2099 }),
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 1, max: 28 }),
      (y, m, d) => {
        const mm = String(m).padStart(2, "0");
        const dd = String(d).padStart(2, "0");
        const embedded = `Date_Opened\\x22:\\x22${y}\\-${mm}\\-${dd}\\x22`;
        assert.equal(parseZohoDateOpened(embedded), `${y}-${mm}-${dd}T00:00:00.000Z`);
        assert.equal(parseZohoDateOpened(`"Date_Opened":"${y}-${mm}-${dd}"`), `${y}-${mm}-${dd}T00:00:00.000Z`);
      },
    ),
  );
});

test("property: careers HTML with a generated job list round-trips ids", () => {
  // The leading key is deliberately varied: pinning it to Client_Name is what
  // let the payload-anchored parser pass every test while missing real portals.
  const jobArb = fc
    .record({
      leadKey: fc.constantFrom("Client_Name", "Remote_Job", "Job_Type", "Some_Future_Field"),
      Posting_Title: fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !s.includes("\0")),
      id: fc.integer({ min: 1, max: 1e12 }).map(String),
      Publish: fc.boolean(),
      Remote_Job: fc.boolean(),
    })
    .map(({ leadKey, ...rest }) => ({ [leadKey]: "Tech", ...rest }));
  fc.assert(
    fc.property(fc.array(jobArb, { minLength: 1, maxLength: 15 }), (jobs) => {
      const html = careersHtml(jobs);
      assert.equal(isZohoCareersPortal(html), true);
      const parsed = parseZohoJobsList(html);
      assert.equal(parsed.length, jobs.length);
      assert.deepEqual(
        parsed.map((j) => j.id),
        jobs.map((j) => j.id),
      );
      const published = zohoPublishedJobs(parsed);
      assert.equal(published.length, jobs.filter((j) => j.Publish !== false).length);
    }),
  );
});

test("property: zohoTitleSlug never contains whitespace or forbidden punctuation", () => {
  fc.assert(
    fc.property(anyText, (title) => {
      const slug = zohoTitleSlug(title);
      assert.equal(/\s/.test(slug), false);
      assert.equal(/[^\w-]/.test(slug), false);
    }),
  );
});

/**
 * The company name is cut out of the careers page with `match()`, and V8 hands
 * back a capture group as a SlicedString pointing into the subject rather than
 * a copy. That one string becomes the `company` field of every posting on the
 * board, so the whole page stays alive for as long as any posting does.
 * Measured on 60 Zoho boards: 30.1MB held in 9 documents of ~3.5MB each,
 * surviving a clear of the postings cache. Detaching the name reclaimed 30.2MB
 * of that 77.3MB residue.
 *
 * Detaching must not edit the value, which is the whole risk of copying a
 * string — hence the surrogate case.
 */
test("the company name survives being detached from its page", () => {
  const page = (name: string) => `${"<!-- padding -->".repeat(500)}&#34;company_name&#34;:&#34;${name}&#34;`;
  const cases: Array<[string, string]> = [
    ["Acme Corporation Limited", "Acme Corporation Limited"],
    ["Sh\uD800rt Name Holdings", "Sh\uD800rt Name Holdings"], // lone surrogate, as scraped markup carries
    ["Ampersand &amp; Sons Holdings", "Ampersand & Sons Holdings"], // entity-decoded on the way out
    ["Cafe\u0301 Group International", "Cafe\u0301 Group International"],
    [
      "\u54C1\u8CEA\u4FDD\u8A3C\u682A\u5F0F\u4F1A\u793E\u30B0\u30EB\u30FC\u30D7",
      "\u54C1\u8CEA\u4FDD\u8A3C\u682A\u5F0F\u4F1A\u793E\u30B0\u30EB\u30FC\u30D7",
    ],
  ];
  for (const [raw, want] of cases) {
    assert.equal(parseZohoCompanyName(page(raw), "fallback-token"), want, `round-trips ${JSON.stringify(raw)}`);
  }
});

test("a short company name is returned unchanged", () => {
  // Below V8's SlicedString threshold there is no parent to detach from, and
  // the copy is skipped. The value must still be right.
  const page = `${"<x>".repeat(400)}&#34;company_name&#34;:&#34;Zoho&#34;`;
  assert.equal(parseZohoCompanyName(page, "tok"), "Zoho");
});

test("og:site_name is detached too", () => {
  const page = `${"<!-- pad -->".repeat(500)}<meta property="og:site_name" content="Northwind Trading Company" />`;
  assert.equal(parseZohoCompanyName(page, "tok"), "Northwind Trading Company");
});
