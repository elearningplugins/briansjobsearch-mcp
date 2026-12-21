import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { dedupeExact } from "../src/core/dedupe.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { postedDate } from "../src/core/isoDate.js";
import { JobStream } from "../src/core/jobStream.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { sweepInputFromFindJobs } from "../src/core/sweepRunner.js";
import type { Job } from "../src/core/types.js";
import type { SearchProvider } from "../src/providers/index.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the seventh staff review: guessed ids merging distinct jobs, readers cutting boards at 40, double widening, breadth lost between routes, and date-only Jobvite and Pinpoint dates read as timestamps. */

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
  source: "web",
  apply_url: url,
  snippet: "",
  salary: null,
  ...over,
});

const ld = (body: object) =>
  `<html><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", ...body })}</script></html>`;

// --- P1: a number guessed from a URL slug is not a posting id ---

test("two openings whose URLs share a year are two jobs in the stream, as in the batch", () => {
  const jobs = [
    job("https://careers.example.com/jobs/software-intern-2027", { title: "Software Intern" }),
    job("https://careers.example.com/jobs/marketing-intern-2027", { title: "Marketing Intern" }),
  ];
  const stream = new JobStream();
  for (const j of jobs) stream.add(j);
  assert.equal(stream.jobs.length, 2);
  assert.equal(dedupeExact(jobs).length, 2);
});

test("a platform-issued id still folds a second link to one requisition", () => {
  const stream = new JobStream();
  const outcomes = [
    "https://boards.greenhouse.io/acme/jobs/1234567",
    "https://boards.greenhouse.io/acme/jobs/1234568",
    "https://job-boards.greenhouse.io/acme/jobs/1234568",
  ].map((url) => stream.add(job(url, { source: "greenhouse" })).outcome);
  assert.deepEqual(outcomes, ["added", "added", "duplicate"]);
});

// --- P1: no reader cuts a board at 40 before the role filter ---

const today = () => new Date().toISOString().slice(0, 10);
const titles = [...Array.from({ length: 40 }, (_, i) => `Software Engineer ${i + 1}`), "Actuary"];

async function readBoard(source: "pinpoint" | "bamboohr" | "jobvite") {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (source === "pinpoint") {
      if (url.endsWith("/postings.json")) {
        return Response.json({
          data: titles.map((title, i) => ({ title, url: `https://acme.pinpointhq.com/postings/${i + 1}` })),
        });
      }
      const i = Number(url.split("/").pop()) - 1;
      return new Response(ld({ title: titles[i], datePosted: today() }));
    }
    if (source === "bamboohr") {
      if (url.endsWith("/careers/list")) {
        return Response.json({ result: titles.map((title, i) => ({ id: String(i + 1), jobOpeningName: title })) });
      }
      return Response.json({ result: { jobOpening: { datePosted: today() } } });
    }
    if (url.endsWith("/acme")) {
      return new Response(titles.map((title, i) => `<a href="/acme/job/o${i + 1}">${title}</a>`).join(""));
    }
    const i = Number(url.split("/o").pop()) - 1;
    return new Response(ld({ title: titles[i], datePosted: today() }));
  }) as typeof fetch;
  return expandBoards({
    boards: [{ source, token: "acme" }],
    roles: ["Actuary"],
    widen_roles: false,
    freshness_hours: 48,
    limit: 0,
  });
}

for (const source of ["pinpoint", "bamboohr", "jobvite"] as const) {
  test(`${source}: an opening past the 40th still comes back when it matches`, async () => {
    const result = await readBoard(source);
    assert.equal(result.meta.postings_seen, 41, "every listed posting is seen");
    assert.deepEqual(
      result.jobs.map((j) => j.title),
      ["Actuary"],
    );
    assert.ok(result.jobs[0]!.posted_at, "the matching posting is the one dated");
  });
}

// --- P2: widened once, at the caller's breadth ---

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
    requests: 0,
    urls_found: 0,
    urls_verified: 0,
    unverified_live: 0,
    unverified_urls: [],
    jobs: 0,
    elapsed_ms: 0,
  },
});

test("a full-sweep find_jobs at near breadth does not accept titles a second widening reaches", async () => {
  const pages: Record<string, string> = {
    "https://example.com/jobs/sdet": "SDET",
    "https://example.com/jobs/mobile": "Mobile Engineer",
  };
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response(
      ld({ title: pages[urlOf(input)], datePosted: new Date().toISOString(), hiringOrganization: { name: "Example" } }),
    )) as typeof fetch;
  const provider: SearchProvider = {
    name: "stub",
    search: async () => Object.entries(pages).map(([url, title]) => ({ url, title, snippet: "", source: "generic" })),
  };
  const result = await findJobs(
    { roles: ["QA"], role_breadth: "near", full_sweep: true, expand_boards: false },
    {
      provider,
      skipLiveness: true,
      wellfound: stubWellfound,
      startFullSweep: () => ({ id: "s1", status: "running" }),
    },
  );
  const found = result.jobs.map((j) => j.title);
  assert.ok(found.includes("SDET"), found.join(", "));
  assert.ok(!found.includes("Mobile Engineer"), found.join(", "));
});

test("find_jobs hands its breadth to the cross-company indexes", async () => {
  const calls: Array<{ role_breadth?: string }> = [];
  await findJobs(
    { roles: ["QA"], role_breadth: "near" },
    {
      provider: { name: "stub", search: async () => [] },
      skipLiveness: true,
      wellfound: stubWellfound,
      vendorSearch: (async (input: { role_breadth?: string }) => {
        calls.push(input);
        return {
          jobs: [],
          boards: [],
          warnings: [],
          meta: { queries: 0, platforms: [], elapsed_ms: 0, exhausted: true },
        };
      }) as never,
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, exhausted: true },
      })) as never,
    },
  );
  assert.equal(calls[0]?.role_breadth, "near");
});

test("plan_search reports the breadth and titles of the sweep it actually started", () => {
  const input = { roles: ["QA"], role_breadth: "near" as const, full_sweep: true };
  const plan = runPlanSearch(input, { startFullSweep: () => ({ id: "s1", status: "running" }) });
  const started = sweepInputFromFindJobs(input);
  assert.equal(plan.sweep_filter_contract?.applies.role_breadth, "near");
  assert.deepEqual(plan.sweep_filter_contract?.applies.roles, started.roles);
});

// --- P2: a day with no time stays a day on every reader ---

test("the shared date helper marks a bare day as day precision", () => {
  assert.equal(postedDate("2026-12-21").dayResolutionOnly, true);
  assert.equal(postedDate("2026-12-21T09:00:00Z").dayResolutionOnly, undefined);
});

for (const source of ["jobvite", "pinpoint"] as const) {
  test(`${source}: a day-only date cannot pass a one-hour window`, async () => {
    const fixed = Date.parse("2026-12-21T00:30:00Z");
    Date.now = () => fixed;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.endsWith("/postings.json")) {
        return Response.json({ data: [{ title: "Actuary", url: "https://acme.pinpointhq.com/postings/1" }] });
      }
      if (url.endsWith("/acme")) return new Response('<a href="/acme/job/o1">Actuary</a>');
      return new Response(ld({ title: "Actuary", datePosted: "2026-12-21" }));
    }) as typeof fetch;
    const hour = await expandBoards({
      boards: [{ source, token: "acme" }],
      roles: ["Actuary"],
      freshness_hours: 1,
      limit: 0,
    });
    assert.deepEqual(hour.jobs, []);
    resetBoardCache();
    const day = await expandBoards({
      boards: [{ source, token: "acme" }],
      roles: ["Actuary"],
      freshness_hours: 24,
      limit: 0,
    });
    assert.equal(day.jobs.length, 1);
    assert.equal(day.jobs[0]!.freshness_confidence, "medium");
  });
}
