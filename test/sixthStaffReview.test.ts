import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { resetBoardCache } from "../src/core/boardCache.js";
import { dedupeExact } from "../src/core/dedupe.js";
import { expandBoards, ldPostedDate } from "../src/core/expandBoards.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { JobStream } from "../src/core/jobStream.js";
import { locationJudge, parseLocation } from "../src/core/location.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import type { Job } from "../src/core/types.js";
import { discoverWellfound } from "../src/core/wellfound.js";
import { wellfoundLeg, type WellfoundLegResult } from "../src/core/wellfoundLeg.js";
import { urlOf } from "./helpers/urlOf.js";
import type { VerifyJobsInput } from "../src/core/verifyJobs.js";

const urlText = (u: VerifyJobsInput["urls"][number]) => (typeof u === "string" ? u : u.url);

/** Findings from the sixth staff review: US namesakes read as foreign, GoHire day-only dates, Wellfound truncation, title breadth across sweep legs, streaming identity and expired sweeps. */

const realFetch = globalThis.fetch;
const realNow = Date.now;
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  resetBoardCache();
});

const job = (url: string, over: Partial<Job> = {}): Job => ({
  id: url,
  title: "QA Engineer",
  company: "Acme",
  location: "Remote",
  remote: true,
  posted_at: null,
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: url,
  snippet: "",
  salary: null,
  ...over,
});

// --- P1: a US state outranks a foreign namesake ---

test("American namesakes of foreign cities stay in the United States", () => {
  for (const raw of ["Dublin, OH", "Vancouver, WA", "Paris, TX", "Melbourne, FL", "Berlin, CT", "Athens, GA"]) {
    assert.equal(parseLocation(raw).country, "United States", raw);
  }
});

test("Indian cities with IN still read as India", () => {
  for (const raw of ["Pune, IN", "Chennai, IN", "Hyderabad, IN", "Bangalore, IN"]) {
    assert.equal(parseLocation(raw).country, "India", raw);
  }
  assert.equal(parseLocation("Indianapolis, IN").country, "United States");
});

test("a search in Dublin, Ohio keeps a posting in Dublin, Ohio", () => {
  assert.equal(locationJudge("Dublin, OH")!("Dublin, OH, United States", false), "match");
  assert.equal(locationJudge("Paris, TX")!("Paris, TX", false), "match");
});

// --- P2: a GoHire day is a day, never a timestamp ---

const ldPage = (body: object) =>
  `<html><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title: "Software Engineer", ...body })}</script></html>`;

test("a page's day-only datePosted stays a bare day", () => {
  assert.equal(ldPostedDate(ldPage({ datePosted: "2026-12-21" }), "https://jobs.gohire.io/a/b-1/"), "2026-12-21");
  assert.equal(
    ldPostedDate(ldPage({ datePosted: "2026-12-21T09:15:00Z" }), "https://jobs.gohire.io/a/b-1/"),
    "2026-12-21T09:15:00.000Z",
  );
});

async function goHire(datePosted: string, freshness_hours: number) {
  const fixed = Date.parse("2026-12-21T00:30:00Z");
  Date.now = () => fixed;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.endsWith("-92706/")) return new Response(ldPage({ datePosted }));
    return new Response('<a href="https://jobs.gohire.io/acme-x/software-engineer-92706/">x</a>');
  }) as typeof fetch;
  return expandBoards({
    boards: [{ source: "gohire", token: "acme-x" }],
    roles: ["Software Engineer"],
    freshness_hours,
    limit: 0,
  });
}

test("a GoHire day-only date cannot prove a posting is under an hour old", async () => {
  const { jobs } = await goHire("2026-12-21", 1);
  assert.deepEqual(jobs, []);
});

test("a GoHire day-only date in a 24-hour window is kept at medium confidence", async () => {
  const { jobs } = await goHire("2026-12-21", 24);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.posted_at, "2026-12-21");
  assert.equal(jobs[0]!.freshness_confidence, "medium");
});

test("a GoHire timestamp is kept at high confidence", async () => {
  const { jobs } = await goHire("2026-12-21T00:10:00Z", 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.freshness_confidence, "high");
});

// --- P2: Wellfound counts what it cut ---

const browsePage = (count: number) =>
  Array.from({ length: count }, (_, i) => `<a href="/jobs/${100000 + i}-actuary">Actuary</a>`).join("");

for (const count of [99, 100, 101]) {
  test(`Wellfound with ${count} matching postings reports them all and says when some were cut`, async () => {
    const discovered = await discoverWellfound({
      roles: ["Actuary"],
      max_pages: 1,
      fetchPage: async () => new Response(browsePage(count)),
    });
    assert.equal(discovered.matched, count);
    const leg = await wellfoundLeg(
      { roles: ["Actuary"], widen_roles: false },
      {
        discover: async () => discovered,
        verify: async ({ urls }) =>
          ({
            jobs: urls.map((url) => job(urlText(url), { title: "Actuary" })),
            warnings: [],
            rejected: [],
            meta: {
              blocked: 0,
              blocked_rate_limited: 0,
              unverified_rate_limited: 0,
              unverified_urls: [],
              requests: urls.length,
            },
          }) as never,
      },
    );
    assert.equal(leg.meta.urls_found, count);
    assert.equal(leg.meta.urls_verified, Math.min(count, 100));
    assert.equal(
      leg.warnings.some((w) => /found \d+ postings and this run verified the first/.test(w)),
      count > 100,
    );
  });
}

test("a sweep's Wellfound leg is capped when matching postings were cut", async () => {
  const meta = {
    unreachable: 0,
    planned: 1,
    read: 1,
    stopped: null,
    failed: false,
    failure_reason: null,
    pages: [],
    rate_limited: false,
    refused: 0,
    requests: 101,
    urls_found: 101,
    urls_verified: 100,
    unverified_live: 0,
    unverified_urls: [],
    jobs: 100,
    elapsed_ms: 1,
  } satisfies WellfoundLegResult["meta"];
  const legs = new Map<string, { state: string; detail?: string }>();
  const runner = createSweepRunner(
    { roles: ["Actuary"], sources: ["wellfound"] },
    {
      catalog: [],
      wellfound: async () => ({ jobs: [], warnings: [], meta }),
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, exhausted: true },
      })) as never,
    },
  );
  await runner({
    onJob: () => {},
    onProgress: () => {},
    onLeg: (id, _label, update) => legs.set(id, { ...legs.get(id), ...update } as never),
  });
  assert.equal(legs.get("wellfound-roles")?.state, "capped");
  assert.match(legs.get("wellfound-roles")?.detail ?? "", /100 of 101/);
});

// --- P2: one title rule across sweep legs ---

const verifiedTitles =
  (titles: string[]) =>
  async ({ urls }: VerifyJobsInput) =>
    ({
      jobs: urls.map((url, i) => job(urlText(url), { title: titles[i]! })),
      warnings: [],
      rejected: [],
      meta: {
        blocked: 0,
        blocked_rate_limited: 0,
        unverified_rate_limited: 0,
        unverified_urls: [],
        requests: urls.length,
      },
    }) as never;

const qaDiscovery = async () => ({
  urls: ["https://wellfound.com/jobs/1-sdet", "https://wellfound.com/jobs/2-mechanical-test-engineer"],
  pages: [{ url: "https://wellfound.com/role/qa", status: 200, postings: 2, kept: 2 }],
  planned: 1,
  stopped: null,
  matched: 2,
});

test("Wellfound with widen_roles false keeps only the literal role", async () => {
  const leg = await wellfoundLeg(
    { roles: ["QA"], widen_roles: false },
    { discover: qaDiscovery, verify: verifiedTitles(["SDET", "Mechanical Test Engineer"]) },
  );
  assert.deepEqual(
    leg.jobs.map((j) => j.title),
    [],
  );
});

test("Wellfound at near breadth keeps SDET and leaves out hardware test roles", async () => {
  const leg = await wellfoundLeg(
    { roles: ["QA"], widen_roles: true, role_breadth: "near" },
    { discover: qaDiscovery, verify: verifiedTitles(["SDET", "Mechanical Test Engineer"]) },
  );
  assert.deepEqual(
    leg.jobs.map((j) => j.title),
    ["SDET"],
  );
});

test("the sweep runner hands every leg the caller's title rule", async () => {
  const seen: Array<{ leg: string; widen_roles?: boolean; role_breadth?: string }> = [];
  const runner = createSweepRunner(
    { roles: ["QA"], sources: ["wellfound", "smartrecruiters"], widen_roles: true, role_breadth: "near" },
    {
      catalog: [],
      wellfound: (async (input: { widen_roles?: boolean; role_breadth?: string }) => {
        seen.push({ leg: "wellfound", widen_roles: input.widen_roles, role_breadth: input.role_breadth });
        return { jobs: [], warnings: [], meta: { read: 0, planned: 0, urls_found: 0, urls_verified: 0 } };
      }) as never,
      vendorSearch: (async (input: { widen_roles?: boolean; role_breadth?: string }) => {
        seen.push({ leg: "vendor", widen_roles: input.widen_roles, role_breadth: input.role_breadth });
        return {
          jobs: [],
          warnings: [],
          meta: { returned: 0, matched: 0, exhausted: true, truncated: false, per_platform: {} },
        };
      }) as never,
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, exhausted: true },
      })) as never,
    },
  );
  await runner({ onJob: () => {}, onProgress: () => {} });
  assert.deepEqual(
    seen.sort((a, b) => a.leg.localeCompare(b.leg)),
    [
      { leg: "vendor", widen_roles: true, role_breadth: "near" },
      { leg: "wellfound", widen_roles: true, role_breadth: "near" },
    ],
  );
});

// --- P2: the stream folds what the batch folds ---

test("a second link to a requisition is a duplicate even when its label points at another requisition", () => {
  const urls = [
    "https://boards.greenhouse.io/acme/jobs/1234567",
    "https://boards.greenhouse.io/acme/jobs/1234568",
    "https://job-boards.greenhouse.io/acme/jobs/1234568",
  ];
  const stream = new JobStream();
  assert.deepEqual(
    urls.map((url) => stream.add(job(url)).outcome),
    ["added", "added", "duplicate"],
  );
  assert.equal(stream.jobs.length, dedupeExact(urls.map((url) => job(url))).length);
});

test("streaming and batch dedupe find the same postings in any arrival order", () => {
  const pool = [
    "https://boards.greenhouse.io/acme/jobs/1234567",
    "https://boards.greenhouse.io/acme/jobs/1234568",
    "https://job-boards.greenhouse.io/acme/jobs/1234568",
    "https://job-boards.greenhouse.io/acme/jobs/1234567",
    "https://boards.greenhouse.io/acme/jobs/1234569",
    "https://jobs.lever.co/acme/7f1c2d3e-0000-4000-8000-000000000001",
  ];
  const postings = (jobs: Job[]) =>
    new Set(jobs.flatMap((j) => [j.apply_url, ...(j.alternate_urls ?? [])]).map((u) => u.replace(/^.*\/jobs\//, "")))
      .size;
  fc.assert(
    fc.property(fc.shuffledSubarray(pool, { minLength: 1 }), (order) => {
      const stream = new JobStream();
      for (const url of order) stream.add(job(url));
      const batch = dedupeExact(order.map((url) => job(url)));
      assert.equal(stream.jobs.length, batch.length);
      assert.equal(postings(stream.jobs), postings(batch));
    }),
  );
});

// --- P3: an expired sweep says so ---

test("a sweep polled after it expired is reported expired, not unknown", async () => {
  const store = new InMemorySweepStore({ startBurst: 5 });
  const handle = store.start(
    { roles: ["QA Engineer"] } as never,
    async () => ({ boards_read: 0, slice_total: 0 }) as never,
  );
  for (let i = 0; i < 50 && store.lookup(handle.id).kind === "found"; i++) {
    const found = store.lookup(handle.id);
    if (found.kind === "found" && found.view.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const later = realNow() + 48 * 3_600_000;
  Date.now = () => later;
  store.list();
  assert.equal(store.lookup(handle.id).kind, "expired");
  assert.equal(store.lookup("never-started").kind, "missing");
});
