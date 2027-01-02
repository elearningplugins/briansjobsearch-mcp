import test from "node:test";
import assert from "node:assert/strict";

import { findJobs } from "../src/core/findJobs.js";
import type { SearchProvider } from "../src/providers/index.js";
import { RateLimitedError } from "../src/core/http.js";
import type { Job } from "../src/core/types.js";
import { urlOf } from "./helpers/urlOf.js";

// The Wellfound role-page leg is a default leg now (#73).
const stubWellfound = async () => ({
  jobs: [],
  warnings: [],
  meta: {
    pages: [],
    unreachable: 0,
    planned: 0,
    read: 0,
    stopped: null,
    failed: false,
    failure_reason: null,
    rate_limited: false,
    refused: 0,
    requests: 1,
    urls_found: 0,
    urls_verified: 0,
    unverified_live: 0,
    unverified_urls: [],
    jobs: 0,
    elapsed_ms: 0,
  },
});

/** find_jobs is the route for hosts with no web search of their own — the one that timed out under a scraping provider in #5. */
const emptyProvider: SearchProvider = {
  name: "stub",
  search: async () => [],
};

function catalogJob(token: string): Job {
  return {
    id: token,
    title: "Staff Quality Assurance Engineer",
    company: token,
    location: "Remote",
    remote: true,
    posted_at: new Date().toISOString(),
    freshness_confidence: "high",
    source: "ashby",
    apply_url: `https://jobs.ashbyhq.com/${token}/1`,
    snippet: "",
    salary: null,
  };
}

function vendorJob(company: string): Job {
  return {
    ...catalogJob(company),
    source: "smartrecruiters",
    apply_url: `https://jobs.smartrecruiters.com/${company}/1`,
  };
}

/** The cross-company indexes, offline. Every test injects one (#12). */
function stubVendor(jobs: Job[] = [], warnings: string[] = []) {
  const calls: unknown[] = [];
  const vendorSearch = async (input: unknown) => {
    calls.push(input);
    return {
      jobs,
      boards: [],
      warnings,
      meta: { queries: 2, platforms: ["smartrecruiters", "workable"], elapsed_ms: 30, exhausted: true },
    };
  };
  return { calls, vendorSearch: vendorSearch as never };
}

function stubSweep(jobs: Job[], warnings: string[] = []) {
  const calls: unknown[] = [];
  const sweep = async (input: unknown) => {
    calls.push(input);
    return {
      jobs,
      warnings,
      meta: { boards_read: 50, slice_total: 608, pages: 1, exhausted: false, elapsed_ms: 120 },
    };
  };
  return { calls, sweep: sweep as never };
}

test("a run with no search results still returns what the catalog found", async () => {
  // The #5 shape: search reveals nothing usable, and the catalog carries the run.
  const { sweep } = stubSweep([catalogJob("second-nature")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]?.company, "second-nature");
});

test("find_jobs preserves Ashby's workplace and excludes hybrid hits from remote searches", async () => {
  const original = globalThis.fetch;
  const id = "c33161f0-1879-40c6-918a-4894fd8f0119";
  const url = `https://jobs.ashbyhq.com/find-conflicts/${id}`;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        jobs: [
          {
            id,
            title: "QA Engineer",
            location: "Chicago",
            publishedAt: new Date().toISOString(),
            isRemote: true,
            workplaceType: "Hybrid",
            jobUrl: url,
          },
        ],
      }),
      { status: 200 },
    )) as typeof fetch;
  try {
    const provider: SearchProvider = {
      name: "stub",
      search: async () => [{ url, title: "QA Engineer", snippet: "", source: "ashby" }],
    };
    const options = { roles: ["QA Engineer"], sources: ["ashby"], use_catalog: false, expand_boards: false };
    const deps = { provider, skipLiveness: true, vendorSearch: stubVendor().vendorSearch };
    const all = await findJobs(options, deps);
    assert.equal(all.jobs.length, 1);
    assert.equal(all.jobs[0]!.workplace, "hybrid");
    assert.equal(all.jobs[0]!.remote, false);
    const remoteOnly = await findJobs({ ...options, remote: true }, deps);
    assert.equal(remoteOnly.jobs.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("the run reports what the sweep read, not just what it found", async () => {
  const { sweep } = stubSweep([catalogJob("acme")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.deepEqual(result.meta.catalog, {
    boards_read: 50,
    slice_total: 608,
    pages: 1,
    exhausted: false,
    jobs_found: 1,
    elapsed_ms: 120,
  });
});

test("the sweep's warnings reach the caller, so a partial read is never silent", async () => {
  const { sweep } = stubSweep([], ["Read 50 of 608 catalogued board(s) before the budget ran out."]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.ok(result.warnings.some((w) => w.includes("50 of 608")));
});

test("the caller's filters are handed to the sweep rather than applied afterwards", async () => {
  const { calls, sweep } = stubSweep([]);
  await findJobs(
    {
      roles: ["QA Engineer"],
      sources: ["ashby"],
      catalog_country: "united states",
      catalog_industry: "computer software",
      catalog_budget_ms: 5_000,
      freshness_hours: 48,
      limit: 10,
    },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    roles: ["QA Engineer"],
    sources: ["ashby"],
    country: "united states",
    industry: "computer software",
    freshness_hours: 48,
    exclude: undefined,
    // Handed on so the board reads leave out postings abroad before the page limit, not after it.
    location: undefined,
    remote: undefined,
    // Widened once on this leg, as on every other find_jobs leg, so a QA search reaches SDET on the catalog too.
    widen_roles: true,
    // Passed through like every other filter: the sweep decides how far a role widens, and a caller who wants QA without hardware test roles has to be able to say so on this leg too.
    role_breadth: undefined,
    limit: 10,
    budget_ms: 5_000,
  });
});

test("use_catalog: false reproduces the search-only run", async () => {
  const { calls, sweep } = stubSweep([catalogJob("acme")]);
  const result = await findJobs(
    { roles: ["QA Engineer"], use_catalog: false },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(result.jobs, []);
  assert.equal(result.meta.catalog, undefined);
});

test("expand_boards: false turns the catalog off too", async () => {
  // The catalog only pays off through board expansion, so asking for a search-only result and getting expanded boards anyway would be a lie.
  const { calls, sweep } = stubSweep([catalogJob("acme")]);
  const result = await findJobs(
    { roles: ["QA Engineer"], expand_boards: false },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.deepEqual(calls, []);
  assert.equal(result.meta.catalog, undefined);
});

test("a sweep that throws degrades the run instead of failing it", async () => {
  const sweep = (async () => {
    throw new Error("catalog file went missing");
  }) as never;
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.deepEqual(result.jobs, []);
  assert.ok(result.warnings.some((w) => /catalog file went missing/.test(w)));
});

test("a search that returns nothing is no longer the end of the run", async () => {
  // This is the #5 failure exactly: search rate-limited into silence.
  const { calls, sweep } = stubSweep([catalogJob("second-nature")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.equal(calls.length, 1, "the sweep runs even when search found nothing to expand");
  assert.equal(result.jobs.length, 1);
  assert.equal(
    result.warnings.some((w) => /No postings matched this search/.test(w)),
    false,
    "a run that found jobs must not also report finding none",
  );
});

test("a run where both search and the catalog come back empty says so plainly", async () => {
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.deepEqual(result.jobs, []);
  assert.ok(result.warnings.some((w) => /No postings matched this search/.test(w)));
});

// --- Failing fast when the search provider is blocking (#7) ---

/** A provider that is rate-limited, the way a scraper is within a few queries. */
function blockedProvider(): SearchProvider {
  return {
    name: "scrape",
    search: async () => {
      throw new RateLimitedError("https://example.test/search");
    },
  };
}

test("a blocked provider ends the run quickly instead of burning cooloffs", async () => {
  // The behaviour #7 measured: five challenges at five minutes each, so a run spent twenty-eight minutes to return five irrelevant jobs.
  const started = Date.now();
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["ashby", "greenhouse", "lever"] },
    {
      provider: blockedProvider(),
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
      })) as never,
    },
  );
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started}ms`);
  assert.deepEqual(result.jobs, []);
});

test("the warning says what happened and what to do about it", async () => {
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["ashby"] },
    {
      provider: blockedProvider(),
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
      })) as never,
    },
  );
  const text = result.warnings.join(" ");
  // Naming the provider, the cause, and a way out — not "0 results".
  assert.match(text, /scrape/i);
  assert.match(text, /rate.?limit|challenge|block/i);
  assert.match(text, /BRAVE_API_KEY|SERPER_API_KEY/);
});

test("a blocked search does not stop the catalog from carrying the run", async () => {
  // Search being blocked is exactly when the catalog matters most.
  const { sweep } = stubSweep([catalogJob("second-nature")]);
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["ashby"] },
    {
      provider: blockedProvider(),
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.equal(result.jobs.length, 1);
  assert.ok(result.warnings.some((w) => /rate.?limit|challenge|block/i.test(w)));
});

// --- The cross-company platform indexes (#12) ---

test("the run reads the cross-company indexes, not only the catalog", async () => {
  // Measured in #12: the index leg took a run from 126 jobs to 178 and the first job from 4.0s to 2.2s. deep_sweep had it; find_jobs did not.
  const vendor = stubVendor([vendorJob("bolt")]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.equal(vendor.calls.length, 1);
  assert.deepEqual(
    result.jobs.map((j) => j.company),
    ["bolt"],
  );
});

test("the index runs before the catalog, so the first job does not wait on a sweep", async () => {
  const order: string[] = [];
  const vendorSearch = (async () => {
    order.push("vendor");
    return { jobs: [], boards: [], warnings: [], meta: { queries: 2, platforms: [], elapsed_ms: 1, exhausted: true } };
  }) as never;
  const sweep = (async () => {
    order.push("catalog");
    return {
      jobs: [],
      warnings: [],
      meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
    };
  }) as never;
  await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch, sweep },
  );
  assert.deepEqual(order, ["vendor", "catalog"]);
});

test("the caller's window and filters reach the index rather than being applied after", async () => {
  const vendor = stubVendor([]);
  const { sweep } = stubSweep([]);
  await findJobs(
    { roles: ["QA Engineer"], freshness_hours: 48, exclude: ["Crypto"], remote: true, limit: 10 },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.deepEqual(vendor.calls[0], {
    roles: ["QA Engineer"],
    freshness_hours: 48,
    exclude: ["Crypto"],
    location: undefined,
    remote: true,
    // The selected platforms, so an unnamed one is never contacted at all.
    sources: undefined,
    // Widened: unwidened, "QA Engineer" returns nothing from an index that keyword-searches descriptions and answers with "Quality Assurance Engineer" titles.
    widen_roles: true,
    // The caller's breadth, so the index accepts the same titles as every other leg.
    role_breadth: undefined,
    budget_ms: 8_000,
    limit: 50,
    // Grouped only after liveness, so a dead requisition cannot hide a live one.
    group_requisitions: false,
  });
});

test("a caller who named only other platforms is not charged for the index", async () => {
  const vendor = stubVendor([vendorJob("bolt")]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["ashby", "greenhouse"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.deepEqual(vendor.calls, []);
  assert.deepEqual(result.jobs, []);
  assert.equal(result.meta.vendor, undefined);
});

test("a caller who named one indexed platform gets only that platform", async () => {
  // One request answers for both platforms, so the filtering has to happen here.
  const workable: Job = { ...vendorJob("acme"), source: "workable", apply_url: "https://jobs.workable.com/acme/1" };
  const vendor = stubVendor([vendorJob("bolt"), workable]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["smartrecruiters"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.equal(vendor.calls.length, 1);
  assert.deepEqual(
    result.jobs.map((j) => j.company),
    ["bolt"],
  );
});

test("use_catalog: false leaves the index out too, because that means search-only", async () => {
  const vendor = stubVendor([vendorJob("bolt")]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"], use_catalog: false },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.deepEqual(vendor.calls, []);
  assert.deepEqual(result.jobs, []);
});

test("the run reports what the index cost and found", async () => {
  const vendor = stubVendor([vendorJob("bolt")]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.deepEqual(result.meta.vendor, {
    queries: 2,
    platforms: ["smartrecruiters", "workable"],
    elapsed_ms: 30,
    exhausted: true,
    jobs_found: 1,
  });
});

test("the index's warnings reach the caller, so a truncated budget is never silent", async () => {
  const vendor = stubVendor([], ["Stopped after 24 requests, with 3 widened title(s) unsearched."]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.ok(result.warnings.some((w) => w.includes("3 widened title(s) unsearched")));
});

test("an index that throws degrades the run instead of failing it", async () => {
  const vendorSearch = (async () => {
    throw new Error("smartrecruiters returned HTTP 503");
  }) as never;
  const { sweep } = stubSweep([catalogJob("second-nature")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch, sweep },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.company),
    ["second-nature"],
  );
  assert.ok(result.warnings.some((w) => /smartrecruiters returned HTTP 503/.test(w)));
});

test("an index hit and a catalog hit for the same posting are one job", async () => {
  const both = vendorJob("bolt");
  const vendor = stubVendor([both]);
  const { sweep } = stubSweep([{ ...both, freshness_confidence: "low", posted_at: null }]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]?.freshness_confidence, "high");
});

test("a run that only the index answered does not also report finding nothing", async () => {
  const vendor = stubVendor([vendorJob("bolt")]);
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(
    result.warnings.some((w) => /No postings matched this search/.test(w)),
    false,
  );
});

test("the index leg runs on a clock, and the caller can set it", async () => {
  // MAX_VENDOR_QUERIES bounds how many requests this makes, not how long they take: 24 requests at a 20s timeout with a retry each is minutes, and find_jobs runs inside a host's deadline.
  const vendor = stubVendor([]);
  const { sweep } = stubSweep([]);
  await findJobs(
    { roles: ["QA Engineer"], vendor_budget_ms: 3_000 },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: vendor.vendorSearch, sweep },
  );
  assert.equal((vendor.calls[0] as { budget_ms: number }).budget_ms, 3_000);
});

test("an index leg cut short by its budget says so rather than looking complete", async () => {
  const vendor = stubVendor(
    [vendorJob("bolt")],
    ["Stopped after 8012ms of a 8000ms budget, with 4 of 9 title(s) unsearched."],
  );
  const cut = async (input: unknown) => {
    const result = await (vendor.vendorSearch as (i: unknown) => Promise<{ meta: { exhausted: boolean } }>)(input);
    return { ...result, meta: { ...result.meta, exhausted: false } };
  };
  const { sweep } = stubSweep([]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    { provider: emptyProvider, skipLiveness: true, wellfound: stubWellfound, vendorSearch: cut as never, sweep },
  );
  assert.equal(result.meta.vendor?.exhausted, false);
  assert.ok(result.warnings.some((w) => /4 of 9 title\(s\) unsearched/.test(w)));
});

test("when a full sweep is rejected, find_jobs still runs the catalog and vendor legs", async () => {
  const { calls: vendorCalls, vendorSearch } = stubVendor([vendorJob("index-co")]);
  const { calls: sweepCalls, sweep } = stubSweep([catalogJob("catalog-co")]);
  const result = await findJobs(
    { roles: ["QA Engineer"], full_sweep: true },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch,
      sweep,
      startFullSweep: () => ({ id: "", status: "rejected", rejection_reason: "Too many sweeps running." }),
    },
  );
  assert.equal(vendorCalls.length, 1, "vendor index should run when no background sweep started");
  assert.equal(sweepCalls.length, 1, "catalog sample should run when no background sweep started");
  assert.equal(result.meta.sweep, undefined);
  assert.ok(result.warnings.some((w) => /Too many sweeps running/.test(w)));
  assert.ok(result.jobs.some((j) => j.company === "catalog-co"));
  assert.ok(result.jobs.some((j) => j.company === "index-co"));
});

test("find_jobs retains structured remote page assertions when titles mention onboarding", async () => {
  const url = "https://example.com/jobs/structured-remote";
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      `<script type="application/ld+json">${JSON.stringify({
        "@type": "JobPosting",
        title: "QA Engineer (in-person onboarding)",
        datePosted: new Date().toISOString(),
        jobLocationType: "TELECOMMUTE",
        jobLocation: { address: { addressLocality: "Chicago", addressCountry: "US" } },
        hiringOrganization: { name: "Example" },
      })}</script>`,
      { status: 200 },
    )) as typeof fetch;
  try {
    const provider: SearchProvider = {
      name: "stub",
      search: async () => [{ url, title: "QA Engineer", snippet: "", source: "generic" }],
    };
    const result = await findJobs(
      { roles: ["QA Engineer"], remote: true, use_catalog: false, expand_boards: false },
      { provider, skipLiveness: true, vendorSearch: stubVendor().vendorSearch },
    );
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0]!.workplace, "remote");
    assert.equal(result.jobs[0]!.remote, true);
  } finally {
    globalThis.fetch = original;
  }
});

// Staff review finding 10: a refused liveness check reached meta.unverified_urls but not the job, so a report rendered from find_jobs showed it as confirmed.
test("find_jobs marks each returned job with its own link status", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response("<h1>Staff Quality Assurance Engineer</h1> Apply", {
      status: urlOf(input).includes("refuses") ? 403 : 200,
    })) as typeof fetch;
  const { sweep } = stubSweep([catalogJob("refuses"), catalogJob("answers")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  const status = Object.fromEntries(result.jobs.map((job) => [job.company, job.link_status]));
  assert.deepEqual(status, { refuses: "unconfirmed", answers: "confirmed" });
  assert.deepEqual(result.meta.unverified_urls, ["https://jobs.ashbyhq.com/refuses/1"]);
});

test("find_jobs marks jobs unchecked when the liveness pass is skipped", async () => {
  const { sweep } = stubSweep([catalogJob("second-nature")]);
  const result = await findJobs(
    { roles: ["QA Engineer"] },
    {
      provider: emptyProvider,
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: stubVendor().vendorSearch,
      sweep,
    },
  );
  assert.equal(result.jobs[0]?.link_status, "unchecked");
});
