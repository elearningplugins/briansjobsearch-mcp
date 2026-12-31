import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { boardsSummary } from "../src/cli/boardsSummary.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSliceRows, type CatalogRow } from "../src/core/catalog.js";
import { CATALOG_SWEEP_PAGE, catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards, recruiteePay, titleMatches } from "../src/core/expandBoards.js";
import { locationJudge, locationLabel } from "../src/core/location.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { leverPay } from "../src/enrich/lever.js";
import { extractSalary } from "../src/enrich/salary.js";

/** Findings from a command-line test of 0.4.24: Lever pay always in dollars, refused boards counted as read, countries the location filter did not know, allowances and empty fields read as pay, and small CLI gaps. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const bjs = (args: string[], input = "") => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input });

test("Lever pay keeps the currency and period Lever states, and never shows an empty or zero range", () => {
  const pay = (range: Record<string, unknown>) => leverPay({ salaryRange: range });
  assert.equal(
    pay({ min: 72400, max: 108600, currency: "GBP", interval: "per-year-salary" }),
    "£72,400 - £108,600 per year",
  );
  assert.equal(
    pay({ min: 56800, max: 85200, currency: "EUR", interval: "per-year-salary" }),
    "€56,800 - €85,200 per year",
  );
  assert.equal(pay({ min: 25, max: 35, currency: "USD", interval: "per-hour-wage" }), "$25 - $35 per hour");
  assert.equal(
    pay({ min: 80000, max: 95000, currency: "CAD", interval: "per-year-salary" }),
    "80,000 - 95,000 CAD per year",
  );
  assert.equal(pay({ min: 90000, currency: "USD" }), "from $90,000");
  assert.equal(pay({ max: 90000, currency: "USD" }), "up to $90,000");
  assert.equal(pay({ min: 100000, max: 100000, currency: "GBP" }), "£100,000");
  assert.equal(pay({ min: 0, max: 0, currency: "USD" }), null);
});

test("an empty Recruitee pay field and a course allowance are not pay", () => {
  assert.equal(recruiteePay({ min: 0, max: 0, currency: "DKK", period: "month" }), null);
  assert.equal(recruiteePay({ min: "0", max: "45000", currency: "DKK", period: "month" }), "up to 45000 DKK per month");
  const benefits =
    "Benefits Development budget for every employee: €800 per year Job-related language courses (English, German, Czech, Spanish, etc.): €350 per year Hybrid working policy";
  assert.equal(extractSalary(benefits), "");
  assert.equal(
    extractSalary("The salary range for this role is $120,000 - $150,000 per year."),
    "$120,000 - $150,000 per year",
  );
});

test("Personio descriptions decode entities in their markup", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><workzag-jobs><position><id>2931638</id><name>Systemingenieur Automatisierung &amp; Teamsteuerung</name><office>Hamburg</office><createdAt>${new Date().toISOString()}</createdAt><jobDescriptions><jobDescription><name>Aufgaben</name><value><![CDATA[<p>Maritime Automatisierung &amp; Teamsteuerung</p>]]></value></jobDescription></jobDescriptions></position></workzag-jobs>`;
  globalThis.fetch = (async () =>
    new Response(xml, { headers: { "content-type": "application/xml" } })) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "personio", token: "avat" }], freshness_hours: 24 });
  const job = result.jobs[0];
  assert.ok(job, result.warnings.join("\n"));
  assert.doesNotMatch(`${job.title} ${job.snippet}`, /&amp;/);
});

test("the location filter knows the countries a US or UK search kept, and still reads US towns named for countries", () => {
  const us = locationJudge("United States")!;
  for (const place of [
    "United Arab Emirates",
    "Nicaragua",
    "Honduras",
    "Russia",
    "Luxembourg",
    "Panama",
    "Jordan",
    "Lebanon",
    "Türkiye",
    "Korea",
    "Kosovo",
    "Riyadh",
    "Doha",
    "Taipei",
  ]) {
    assert.equal(us(`Remote, ${place}`, true), "abroad", place);
  }
  assert.equal(locationJudge("United Kingdom")!("Dubai", false), "abroad");
  assert.equal(locationJudge("Canada")!("Managua, Nicaragua", false), "abroad");
  for (const town of [
    "Lebanon, PA",
    "Mexico, NY",
    "Peru, IN",
    "Poland, OH",
    "Mexico, Missouri",
    "Panama City, FL",
    "Moscow, ID",
  ]) {
    assert.equal(us(town, false), "match", town);
  }
  assert.equal(locationLabel("Australia, WA"), "🇦🇺 WA, Australia");
  assert.equal(locationLabel("Germany, Bavaria"), "🇩🇪 Bavaria, Germany");
});

test("the sweep summary counts refused boards apart from read ones", () => {
  assert.equal(
    boardsSummary({ boards_read: 8995, slice_total: 8995, throttled: { greenhouse: 8495 } }),
    "read 500 of 8995 board(s) (8495 more refused, unreadable or with a host that could not be confirmed; see the warnings)",
  );
  assert.equal(boardsSummary({ boards_read: 1290, slice_total: 1290 }), "read 1290 of 1290 board(s)");
});

/** Third staff review of #268: a board rejected because its host could not be confirmed public was summed as read. */
test("the sweep summary counts boards rejected before reading apart from read ones", () => {
  assert.equal(
    boardsSummary({ boards_read: 1, slice_total: 1, boards_unconfirmed: 1 }),
    "read 0 of 1 board(s) (1 more refused, unreadable or with a host that could not be confirmed; see the warnings)",
  );
});

test("a sweep reports the first offset every finished page has covered, though pages finish out of order", async () => {
  const rows: CatalogRow[] = Array.from({ length: CATALOG_SWEEP_PAGE * 3 }, (_, i) => ({
    source: "ashby",
    token: `board-${i}`,
    name: `Board ${i}`,
    industry: "computer software",
    country: "united states",
  }));
  const seen: number[] = [];
  let call = 0;
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true, concurrency: 3 }, rows, {
    // The first page is slowest, so the later two finish before it.
    expand: async () => {
      const delay = call++ === 0 ? 40 : 5;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return { jobs: [], warnings: [] };
    },
    onProgress: ({ resume_offset, phase }) => {
      if (!phase && resume_offset !== undefined) seen.push(resume_offset);
    },
  });
  assert.deepEqual(seen, [0, 0, CATALOG_SWEEP_PAGE * 3]);
});

test("the catalog's country filter takes a code or an abbreviation", () => {
  const named = catalogSliceRows({ country: "United States" }).length;
  assert.ok(named > 1000);
  for (const spelling of ["US", "usa", "united  states"]) {
    assert.equal(catalogSliceRows({ country: spelling }).length, named, spelling);
  }
});

test("a role's field form matches its interns, leads and managers, not another field's", () => {
  const roles = widenRoles(["Software Engineer"]);
  for (const title of [
    "Software Engineering Intern",
    "Software Engineering Team Lead",
    "Software Engineering Internship (Summer 2027)",
    "Software Engineering Manager",
  ]) {
    assert.equal(titleMatches(title, roles), true, title);
  }
  for (const title of ["Data Engineering Intern", "Sales Engineering Manager", "Quality Engineering Manager"]) {
    assert.equal(titleMatches(title, roles), false, title);
  }
});

test("bjs report names a missing, unreadable or job-less input, and warns on an empty one", () => {
  const none = bjs(["report"]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /report needs --in/);
  const wrong = bjs(["report"], '{"meta":{}}');
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /report input has no jobs/);
  const garbled = bjs(["report"], "nope");
  assert.equal(garbled.status, 2);
  assert.match(garbled.stderr, /report input is not JSON/);
});

test("help says --keywords widens, --seniority ranks, and verify's freshness default", () => {
  const help = bjs(["help"]).stdout;
  assert.match(help, /--keywords <a,b>.*A job matching a role OR a keyword is kept, so this widens/);
  assert.match(help, /--seniority <level>.*Ranks that level first; others still appear/);
  assert.match(help.split("Options for `verify`:")[1] ?? "", /--freshness <hours>\s+Default 24/);
});

test("a posting page with no pay leaves salary null, not an empty string", async () => {
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: "Customer Marketing Manager",
    datePosted: new Date().toISOString(),
    hiringOrganization: { "@type": "Organization", name: "Acme" },
    description: "Benefits: language courses €350 per year.",
  })}</script></head><body>Customer Marketing Manager</body></html>`;
  globalThis.fetch = (async () => new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;
  const result = await verifyJobs({ urls: ["https://acme.example/careers/1"], require_live: false });
  assert.equal(result.jobs.length, 1, result.warnings.join("\n"));
  assert.equal(result.jobs[0]!.salary, null);
});
