import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { checkPositionals, CliUsageError, parseArgs } from "../src/cli/args.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { locationJudge, searchPlaces } from "../src/core/location.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { resetSweeps, startSweep, type SweepRunner } from "../src/core/sweepJobs.js";
import { parseSmartRecruiters, vendorSearch } from "../src/core/vendorSearch.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the ef9943f launch retest: conflicting job details, search relevance, CLI typos and misleading messages. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
  resetRateLimits();
  resetSweeps();
});

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const day = (hours: number) => ago(hours).slice(0, 10);

/** Serves by URL; a number is an empty answer with that status. */
function serve(reply: (url: string) => string | number): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    seen.push(url);
    const body = reply(url);
    return typeof body === "number" ? new Response("", { status: body }) : new Response(body);
  }) as typeof fetch;
  return seen;
}

const ldPage = (posting: object, extra = "") =>
  `<html><head><title>Job</title><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", ...posting })}</script></head><body>${extra}<p>Apply now</p></body></html>`;

// --- Workable ---

const WORKABLE_ID = "aBqGaJZmSFgugG4XDpHefj";
const WORKABLE_URL = `https://jobs.workable.com/view/${WORKABLE_ID}/hybrid-data-analyst-in-sofia-at-acme`;
const workableJob = (extra: object = {}) =>
  JSON.stringify({
    title: "Data Analyst",
    state: "published",
    created: ago(3),
    url: WORKABLE_URL,
    company: { title: "Acme" },
    location: { city: "Sofia", subregion: "Sofia City Province", countryName: "Bulgaria" },
    workplace: "hybrid",
    description: "<p>Read data.</p>",
    ...extra,
  });
const workablePage = ldPage({
  title: "Data Analyst",
  datePosted: ago(3),
  hiringOrganization: { name: "Acme" },
  jobLocationType: "TELECOMMUTE",
});
const isApi = (url: string) => url.includes("/api/v1/jobs/");

test("a hybrid Workable job stays hybrid and keeps its place when verified, whatever the page's markup says", async () => {
  serve((url) => (isApi(url) ? workableJob() : workablePage));
  const { jobs } = await verifyJobs({ urls: [WORKABLE_URL], freshness_hours: 24 });
  assert.equal(jobs[0]?.workplace, "hybrid");
  assert.equal(jobs[0]?.remote, false);
  assert.equal(jobs[0]?.location, "Sofia, Sofia City Province, Bulgaria");
  assert.equal(jobs[0]?.company, "Acme");
  assert.equal(jobs[0]?.freshness_confidence, "high");
  assert.equal(jobs[0]?.link_status, "confirmed");
});

test("a remote Workable job keeps its location when verified", async () => {
  serve((url) => (isApi(url) ? workableJob({ workplace: "remote" }) : workablePage));
  const { jobs } = await verifyJobs({ urls: [WORKABLE_URL], freshness_hours: 24 });
  assert.equal(jobs[0]?.remote, true);
  assert.match(jobs[0]?.location ?? "", /Sofia/);
});

test("Workable pay is read from its own fields, or from any section of the posting", async () => {
  const pay = async (extra: object) => {
    serve((url) => (isApi(url) ? workableJob(extra) : workablePage));
    return (await verifyJobs({ urls: [WORKABLE_URL], freshness_hours: 24 })).jobs[0]?.salary ?? "";
  };
  assert.match(
    await pay({ salaryFrom: 65000, salaryTo: 74500, salaryCurrencyIsoCode: "USD", salaryFrequency: "year" }),
    /USD 65,000 – 74,500 per year/,
  );
  assert.match(await pay({ benefitsSection: "<p>Salary: $90,000 - $110,000 per year</p>" }), /90,000/);
  assert.equal(await pay({ salaryFrom: 65000 }), "", "an amount with no currency is not a stated salary");
});

test("a Workable posting that is gone or unpublished is rejected, and a refused record falls back to the page", async () => {
  serve((url) => (isApi(url) ? 404 : workablePage));
  assert.match((await verifyJobs({ urls: [WORKABLE_URL] })).rejected[0]?.reason ?? "", /gone/);
  serve((url) => (isApi(url) ? workableJob({ state: "archived" }) : workablePage));
  assert.match((await verifyJobs({ urls: [WORKABLE_URL] })).rejected[0]?.reason ?? "", /no longer lists/);
  serve((url) => (isApi(url) ? 403 : workablePage));
  assert.equal((await verifyJobs({ urls: [WORKABLE_URL] })).jobs[0]?.title, "Data Analyst");
});

test("a Workable board link, which names no employer, verifies with the job's own details", async () => {
  const link = "https://apply.workable.com/j/0A1B2C3D4E";
  const landing =
    '<html><head><meta property="og:title" content="Data Analyst (Remote) - Acme &amp; Co"></head></html>';
  const posting = (extra: object = {}) =>
    JSON.stringify({
      title: "Data Analyst (Remote)",
      state: "published",
      workplace: "hybrid",
      remote: false,
      published: `${day(3)}T00:00:00.000Z`,
      location: { city: "Athens", region: "Attica", country: "Greece" },
      salary_from: 65000,
      salary_to: 74500,
      salary_currency_iso_code: "USD",
      salary_frequency: "year",
      description: "<p>Read data.</p>",
      ...extra,
    });
  const answer = (record: string | number, landsOn = "https://apply.workable.com/acme/j/0A1B2C3D4E") => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const api = urlOf(input) === "https://apply.workable.com/api/v2/accounts/acme/jobs/0A1B2C3D4E";
      const response =
        api && typeof record === "number"
          ? new Response("", { status: record })
          : new Response(api ? String(record) : landing);
      Object.defineProperty(response, "url", { value: api ? urlOf(input) : landsOn });
      return response;
    }) as typeof fetch;
    return verifyJobs({ urls: [link], freshness_hours: 0 });
  };
  const [job] = (await answer(posting())).jobs;
  assert.equal(job?.title, "Data Analyst (Remote)");
  assert.equal(job?.company, "Acme & Co");
  assert.equal(job?.location, "Athens, Attica, Greece");
  assert.equal(job?.workplace, "hybrid");
  assert.equal(job?.posted_at?.slice(0, 10), day(3));
  assert.equal(job?.freshness_confidence, "medium");
  assert.equal(job?.salary, "USD 65,000 – 74,500 per year");
  assert.equal(job?.apply_url, link);
  assert.match((await answer(404)).rejected[0]?.reason ?? "", /gone/);
  assert.match((await answer(posting(), "https://apply.workable.com/oops")).rejected[0]?.reason ?? "", /gone/);
});

test("a title that says hybrid outranks a page's remote-work markup", async () => {
  serve(() => ldPage({ title: "Data Analyst (Hybrid)", datePosted: ago(3), jobLocationType: "TELECOMMUTE" }));
  const { jobs } = await verifyJobs({ urls: ["https://careers.example.com/jobs/1"], require_live: false });
  assert.equal(jobs[0]?.workplace, "hybrid");
  assert.equal(jobs[0]?.remote, false);
});

// --- Breezy ---

const breezyJob = (id: string, name: string, published: string, location: object = {}) => ({
  id,
  name,
  url: `https://acme.breezy.hr/p/${id}-role`,
  published_date: published,
  location: { name: "München, DE", ...location },
  company: { name: "Acme" },
});
const breezy = (jobs: object[], page: (url: string) => string | number) =>
  serve((url) => (url.endsWith("/json") ? JSON.stringify(jobs) : page(url)));
const readBreezy = (extra: object = {}) =>
  expandBoards({
    boards: [{ source: "breezy", token: "acme" }],
    roles: ["Data Analyst"],
    freshness_hours: 24,
    widen_roles: false,
    ...extra,
  });

test("a Breezy job republished today is dated from its own page, so an old one is not returned as new", async () => {
  breezy([breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(2))], () => ldPage({ datePosted: day(45 * 24) }));
  assert.deepEqual((await readBreezy()).jobs, []);
  resetBoardCache();
  const { jobs } = await readBreezy({ freshness_hours: 24 * 90 });
  assert.equal(jobs[0]?.posted_at?.slice(0, 10), day(45 * 24));
  assert.equal(jobs[0]?.freshness_confidence, "medium");
});

test("a Breezy job whose page agrees with the feed is still new", async () => {
  breezy([breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(1))], () => ldPage({ datePosted: day(0) }));
  assert.equal((await readBreezy()).jobs.length, 1);
});

test("only Breezy jobs that match and could be new cost a page read", async () => {
  const seen = breezy(
    [
      breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(2)),
      breezyJob("aaaaaaaaaaaa02", "Line Cook", ago(2)),
      breezyJob("aaaaaaaaaaaa03", "Data Analyst II", ago(24 * 30)),
    ],
    () => ldPage({ datePosted: day(0) }),
  );
  const { jobs } = await readBreezy();
  assert.equal(jobs.length, 1, "a republish date outside the window proves the job is older still");
  assert.deepEqual(
    seen.filter((url) => url.includes("/p/")),
    ["https://acme.breezy.hr/p/aaaaaaaaaaaa01-role"],
  );
});

test("a Breezy date page that refuses leaves the job undated, never dated by the republish", async () => {
  breezy([breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(2))], () => 403);
  const { jobs, warnings } = await readBreezy();
  assert.equal(jobs[0]?.posted_at, null);
  assert.equal(jobs[0]?.freshness_confidence, "low");
  assert.ok(warnings.some((w) => /undated because the page that states their date refused/.test(w)));
});

test("a cached Breezy board is not undated for a wider window that follows", async () => {
  breezy([breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(24 * 10))], () => ldPage({ datePosted: day(24 * 12) }));
  assert.deepEqual((await readBreezy({ max_age_ms: 60_000 })).jobs, []);
  const { jobs } = await readBreezy({ max_age_ms: 60_000, freshness_hours: 24 * 30 });
  assert.equal(jobs[0]?.posted_at?.slice(0, 10), day(24 * 12));
});

test("a hybrid Breezy job is hybrid from its board and from its page", async () => {
  const page = ldPage(
    { title: "Data Analyst", datePosted: day(0), jobLocationType: "TELECOMMUTE" },
    '<li><i class="fa fa-wifi"></i><span class="polygot">Hybrid (Remote und Präsenz)</span></li>',
  );
  breezy(
    [
      breezyJob("aaaaaaaaaaaa01", "Data Analyst", ago(1), {
        is_remote: true,
        remote_details: { value: "hybrid", label: "Hybrid (teils remote, teils vor Ort)" },
      }),
    ],
    () => page,
  );
  const [listed] = (await readBreezy()).jobs;
  assert.equal(listed?.workplace, "hybrid");
  assert.equal(listed?.remote, false);
  const [verified] = (await verifyJobs({ urls: [listed!.apply_url], freshness_hours: 0 })).jobs;
  assert.equal(verified?.workplace, "hybrid");
  assert.equal(verified?.remote, false);
});

// --- Relevance ---

test("a title that names another function's manager is not a match for the one asked for", () => {
  for (const title of [
    "Product Marketing Manager",
    "Senior Product Marketing Manager, Partnerships & Integrations",
    "Engineering Manager, Product",
    "Product Sales Manager",
    "Director of Product Marketing",
  ]) {
    assert.equal(titleMatches(title, ["Product Manager", "Director of Product"]), false, title);
  }
  for (const title of [
    "Product Manager, Marketing Tools",
    "Senior Product Manager, Engineering Platform",
    "Product Growth Manager",
    "Product & Marketing Manager",
    "Manager, Product",
    "Director of Product",
  ]) {
    assert.equal(titleMatches(title, ["Product Manager", "Director of Product"]), true, title);
  }
  assert.equal(titleMatches("Senior Product Marketing Manager", ["Product Marketing Manager"]), true);
  assert.equal(titleMatches("Product Engineering Manager", ["Engineering Manager"]), true);
  assert.equal(titleMatches("Data Engineering Analyst", ["Data Analyst"]), true, "only management titles are split");
});

test("a data analyst search reaches business intelligence titles and not machine learning ones", () => {
  const widened = widenRoles(["Data Analyst"]);
  assert.ok(titleMatches("Junior Business Intelligence Analyst", widened));
  assert.ok(!widened.some((role) => /Machine Learning|Research|AI Engineer/.test(role)));
  assert.ok(widenRoles(["BI Analyst"]).includes("Data Analyst"));
  assert.ok(widenRoles(["Data Scientist"]).includes("Machine Learning Engineer"));
});

test("index titles arrive decoded, and a job in Tunisia is abroad for a Chicago search", () => {
  const { jobs } = parseSmartRecruiters({
    content: [
      { name: "Reporting &amp; Analytics Analyst &nbsp; ", applyUrl: "https://jobs.smartrecruiters.com/acme/1234567" },
    ],
  });
  assert.equal(jobs[0]?.title, "Reporting & Analytics Analyst");
  assert.equal(locationJudge("Chicago")?.("Tunisia", true), "abroad");
});

test("the places a search names are the ones an index can be asked for", () => {
  assert.deepEqual(searchPlaces("Chicago"), [{ text: "Chicago", country: false }]);
  assert.deepEqual(searchPlaces("London; Berlin"), [
    { text: "London", country: false },
    { text: "Berlin", country: false },
  ]);
  assert.deepEqual(searchPlaces("United States"), [{ text: "United States", country: true }]);
  assert.deepEqual(searchPlaces("Remote"), []);
  assert.deepEqual(searchPlaces(undefined), []);
});

const askIndexes = async (input: object) => {
  const urls: string[] = [];
  await vendorSearch(
    { roles: ["Data Analyst"], widen_roles: false, ...input },
    {
      record: () => {},
      fetch: async (url) => {
        urls.push(url);
        return {};
      },
    },
  );
  return urls;
};

test("a search with a place asks both indexes for that place first", async () => {
  const urls = await askIndexes({ location: "Chicago" });
  assert.match(urls[0]!, /smartrecruiters.*keyword=Data%20Analyst%20Chicago/);
  assert.match(urls[1]!, /workable.*query=Data%20Analyst&location=Chicago/);
  assert.equal(urls.length, 4, "then the wider search runs as before");
});

test("a country goes only to the index that can filter on one, and a source filter still holds", async () => {
  const country = await askIndexes({ location: "United States" });
  assert.equal(country.filter((url) => /United%20States/.test(url)).length, 1);
  const one = await askIndexes({ location: "Chicago", sources: ["workable"] });
  assert.ok(one.every((url) => url.includes("workable")));
  assert.equal((await askIndexes({})).length, 2);
});

// --- Messages ---

test("the request cap names the titles it left out and recommends no option a caller may not have", async () => {
  const roles = Array.from({ length: 30 }, (_, i) => `Role ${i}`);
  const { warnings } = await vendorSearch({ roles, widen_roles: false }, { record: () => {}, fetch: async () => ({}) });
  const warning = warnings.find((w) => /^Stopped after 24 requests/.test(w)) ?? "";
  assert.match(warning, /unsearched: Role 12, /);
  assert.doesNotMatch(warnings.join(" "), /widen_roles|budget_ms/);
});

async function report(phase: string, allow: boolean) {
  const run: SweepRunner = ({ onProgress }) => {
    onProgress({ boards_read: 1000, slice_total: 1000, jobs: 5, phase });
    return new Promise(() => {});
  };
  const [client, server] = [new Client({ name: "t", version: "0" }), createServer()];
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  try {
    const { id } = startSweep({ roles: ["QA Engineer"], freshness_hours: 24 }, run);
    const job = { title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1", link_status: "confirmed" };
    const result = await client.callTool({
      name: "render_report",
      arguments: { jobs: [job], open: false, sweep_id: id, ...(allow ? { allow_partial: true } : {}) },
    });
    const body = (result.content as Array<{ text: string }>)[0]!.text;
    if (!allow) return body;
    const path = (JSON.parse(body) as { path: string }).path;
    const html = readFileSync(path, "utf8");
    rmSync(path);
    return html;
  } finally {
    resetSweeps();
    await Promise.all([client.close(), server.close()]);
  }
}

test("a report asked for during the pay check says pay is being checked, not that it has not started", async () => {
  const phase = "checking pay on 250 of 5579 catalog candidates";
  const refusal = await report(phase, false);
  assert.match(refusal, /is now checking pay on 250 of 5579/);
  assert.match(refusal, /pay may still be added/);
  assert.doesNotMatch(refusal, /have not been through|whole board catalog|what that pass adds/);
  const html = await report(phase, true);
  assert.match(html, /Pay may be missing on some postings/);
  assert.doesNotMatch(html, /boards not yet read/);
});

test("a report asked for during a retry round still says postings and pay are to come", async () => {
  const phase = "retrying 50 of 300 rate-limited boards, round 1";
  assert.match(await report(phase, false), /postings on rate-limited boards and pay may still be added/);
  assert.match(await report(phase, true), /still being retried are missing/);
});

// --- CLI ---

test("a blank list, a one-dash flag and a repeated flag are refused instead of widening the search", () => {
  for (const argv of [["--sources="], ["--sources", " "], ["--sources", ","], ["--roles", ""]]) {
    assert.throws(() => parseArgs(argv), /needs a value/, argv.join(" "));
  }
  assert.throws(() => parseArgs(["-sources", "ashby"]), /did you mean --sources/);
  assert.throws(() => parseArgs(["--sources", "ashby", "--sources", "lever"]), /more than once/);
  assert.equal(parseArgs(["--offset", "-1"]).flags.offset, "-1", "a value may start with a dash");
});

test("a stray word is refused by commands that read none, with the quoting hint", () => {
  assert.throws(
    () => checkPositionals("plan", parseArgs(["--roles", "Software", "Engineer"])),
    (error) => {
      assert.ok(error instanceof CliUsageError);
      assert.match(error.message, /--roles "Software Engineer"/);
      return true;
    },
  );
  assert.doesNotThrow(() => checkPositionals("verify", parseArgs(["https://example.com/a"])));
  assert.doesNotThrow(() => checkPositionals("scan", parseArgs(["example.com"])));
});
