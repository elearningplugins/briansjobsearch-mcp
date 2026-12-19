import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { findJobs } from "../src/core/findJobs.js";
import { locationJudge } from "../src/core/location.js";
import { searchFit, titleLevel } from "../src/core/searchFit.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import type { FindJobsInput, Job } from "../src/core/types.js";
import type { VendorSearchResult } from "../src/core/vendorSearch.js";
import { urlOf } from "./helpers/urlOf.js";

/** Launch QA findings 2, 3 and 5: SmartRecruiters dates survive verification, results fit the place and level asked for, and undated links are dated from their own page. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const job = (title: string, location: string, extra: Partial<Job> = {}): Job => ({
  id: title + location,
  title,
  company: `Co ${title} ${location}`,
  location,
  remote: false,
  workplace: null,
  posted_at: hoursAgo(1),
  freshness_confidence: "high",
  source: "workable",
  apply_url: `https://jobs.workable.com/view/${encodeURIComponent(title + location).replace(/[^\w]/g, "")}/x`,
  snippet: "",
  salary: null,
  ...extra,
});

const vendor = (jobs: Job[]) =>
  (async (): Promise<VendorSearchResult> => ({
    jobs,
    boards: [],
    warnings: [],
    meta: {
      queries: 1,
      platforms: ["workable"],
      elapsed_ms: 1,
      exhausted: true,
      matched: jobs.length,
      returned: jobs.length,
      truncated: false,
      per_platform: {},
    },
  })) as never;

const search = (jobs: Job[], input: Partial<FindJobsInput> = {}) =>
  findJobs(
    { roles: ["Data Analyst"], sources: ["workable"], freshness_hours: 168, limit: 10, ...input },
    { provider: { name: "fixture", search: async () => [] }, vendorSearch: vendor(jobs), sweep: noSweep },
  );
const noSweep = (async () => ({
  jobs: [],
  warnings: [],
  meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
})) as never;

test("a place is judged against the location the search asked for", () => {
  const chicago = locationJudge("Chicago")!;
  assert.equal(chicago("Chicago, IL, us", false), "match");
  assert.equal(chicago("New York, NY; Chicago, IL", false), "match");
  assert.equal(chicago("Plano, TX, us", false), "elsewhere");
  assert.equal(chicago("Montevideo, Montevideo Department, uy", false), "abroad");
  assert.equal(chicago("London, England, United Kingdom", false), "abroad");
  assert.equal(chicago("United States", true), "possible");
  assert.equal(chicago("", false), "possible");
  assert.equal(locationJudge("Chicago, IL")!("Chicago, Illinois, United States", false), "match");
  assert.equal(locationJudge("Illinois")!("Evanston, IL", false), "match");
  assert.equal(locationJudge("United States")!("Austin, TX", false), "match");
  assert.equal(locationJudge("United States")!("Remote - India", true), "abroad");
  assert.equal(locationJudge("Chicago or London")!("London, UK", false), "match");
});

test("a guessed country never rules a posting out, and a request naming no place judges nothing", () => {
  assert.notEqual(locationJudge("Toronto, Canada")!("London, ON", false), "abroad");
  // An area the parser cannot place matches nothing, but it must not exclude anything either.
  assert.notEqual(locationJudge("Midwest")!("London, UK", false), "abroad");
  assert.equal(locationJudge("Remote"), null);
  assert.equal(locationJudge(""), null);
  assert.equal(locationJudge(undefined), null);
});

test("a title's level is read only where it states one", () => {
  assert.equal(titleLevel("Senior Data Engineer, Vice President"), "director");
  assert.equal(titleLevel("Jr. Data Analyst"), "junior");
  assert.equal(titleLevel("Internal Tools Engineer"), null);
  assert.equal(titleLevel("Data Analyst"), null);
});

test("asked-for titles and levels rank ahead of widened and contradicted ones, and undated jobs last", () => {
  const { compare } = searchFit({ roles: ["Data Analyst"], seniority: "junior" });
  const order = [
    job("Data Analyst", "", { posted_at: null }),
    job("Senior Data Analyst", ""),
    job("Data Engineer", ""),
    job("Marketing Data Analyst", ""),
  ].sort(compare);
  assert.deepEqual(
    order.map((j) => j.title),
    ["Marketing Data Analyst", "Data Engineer", "Senior Data Analyst", "Data Analyst"],
  );
});

test("find_jobs leads with the requested place and title and leaves out other countries", async () => {
  globalThis.fetch = (async () => new Response("<h1>Job</h1> Apply now")) as typeof fetch;
  const result = await search(
    [
      job("Data Platform Engineer", "Plano, TX, us"),
      job("Data Scientist", "Montevideo, Montevideo Department, uy"),
      job("Data Engineer", "London, England, United Kingdom"),
      job("Data Engineer", "Chicago, IL, us"),
      job("Data Analyst", "Chicago, IL, us", { posted_at: hoursAgo(90) }),
    ],
    { location: "Chicago", seniority: "junior" },
  );
  assert.deepEqual(
    result.jobs.map((j) => `${j.title} | ${j.location}`),
    ["Data Analyst | Chicago, IL, us", "Data Engineer | Chicago, IL, us", "Data Platform Engineer | Plano, TX, us"],
  );
  assert.ok(
    result.warnings.some((w) => /Left out 2 posting\(s\) stated to be in another country than "Chicago"/.test(w)),
  );
  assert.ok(result.warnings.some((w) => /1 of the 3 returned posting\(s\) do not name "Chicago"/.test(w)));
});

test("find_jobs dates an undated posting from its own page, and drops it when that page is stale or expired", async () => {
  const page = (ld: object) =>
    new Response(
      `<h1>Data Analyst</h1> Apply now <script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Data Analyst", ...ld })}</script>`,
    );
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("stale")) return page({ datePosted: hoursAgo(2000) });
    if (url.includes("expired")) return page({ validThrough: hoursAgo(500) });
    if (url.includes("fresh")) return page({ datePosted: hoursAgo(3) });
    return new Response("<h1>Data Analyst</h1> Apply now");
  }) as typeof fetch;
  const undated = (slug: string) =>
    job("Data Analyst", slug, {
      posted_at: null,
      freshness_confidence: "low",
      apply_url: `https://${slug}.applytojob.com/apply/Ab12Cd34Ef/Data-Analyst`,
    });
  const result = await search(["stale", "expired", "fresh", "silent"].map(undated));
  assert.deepEqual(
    result.jobs.map((j) => [j.location, j.posted_at !== null, j.freshness_confidence]),
    [
      ["fresh", true, "medium"],
      ["silent", false, "low"],
    ],
  );
  assert.ok(result.warnings.some((w) => /Dropped 2 undated posting\(s\)/.test(w)));
  assert.ok(result.warnings.some((w) => /^1 posting\(s\) carry no trustworthy timestamp/.test(w)));
});

const SR = "https://jobs.smartrecruiters.com/Lakeshore/744000167946219";
const srPosting = {
  name: "Sales Data Analyst",
  active: true,
  releasedDate: hoursAgo(2),
  company: { name: "Lakeshore Learning" },
  location: { city: "Carson", region: "CA", country: "us", remote: true },
  jobAd: { sections: { jobDescription: { title: "Job", text: "<p>Analyse sales.</p>" } } },
};

test("verify_jobs keeps the date and location SmartRecruiters states", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).startsWith("https://api.smartrecruiters.com/v1/companies/Lakeshore/postings/744000167946219")
      ? Response.json(srPosting)
      : new Response("<h1>Sales Data Analyst</h1> Apply now")) as typeof fetch;
  const result = await verifyJobs({ urls: [`${SR}-sales-data-analyst`], freshness_hours: 24, drop_undated: true });
  assert.equal(result.jobs.length, 1, JSON.stringify(result.rejected));
  assert.equal(result.jobs[0]!.posted_at, srPosting.releasedDate);
  assert.equal(result.jobs[0]!.freshness_confidence, "high");
  assert.equal(result.jobs[0]!.location, "Carson, CA, us");
  assert.equal(result.jobs[0]!.remote, true);
});

test("a refused SmartRecruiters API costs the date, not the posting, and a removed one is closed", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).includes("api.smartrecruiters.com")
      ? new Response("", { status: 403 })
      : new Response(
          '<meta property="og:title" content="Sales Data Analyst"><h1>Sales Data Analyst</h1>',
        )) as typeof fetch;
  const refused = await verifyJobs({ urls: [SR], freshness_hours: 24 });
  assert.equal(refused.jobs.length, 1, JSON.stringify(refused.rejected));
  assert.equal(refused.jobs[0]!.posted_at, null);

  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
  const gone = await verifyJobs({ urls: [SR], freshness_hours: 24 });
  assert.equal(gone.jobs.length, 0);
  assert.match(gone.rejected[0]!.reason, /SmartRecruiters answers 404/);
});
