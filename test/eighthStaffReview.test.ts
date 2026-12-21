import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the eighth staff review, ported from the reviewer's own regression file: role-shaped reads served from a cache for another role, explicit roles lost in widening, day-only Workable and Workday dates in a one-hour window, dead Jobvite links, an unwidened bounded catalog leg, and Lever EU postings read from the global API. */

const realFetch = globalThis.fetch;
const realNow = Date.now;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  resetBoardCache();
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

/** Half past midnight UTC, still moving, so a calendar day can look half an hour old. */
const halfPastMidnight = () => {
  const base = realNow();
  Date.now = () => Date.parse("2026-12-21T00:30:00Z") + (realNow() - base);
};
const ld = (body: object) =>
  `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", ...body })}</script>`;
const board = (source: "greenhouse" | "bamboohr" | "jobvite" | "pinpoint") => ({
  source,
  token: "acmee",
  name: "Acme",
  industry: "",
  country: "",
});
const greenhouse = (title: string) =>
  Response.json({
    jobs: [
      {
        id: 123,
        title,
        absolute_url: "https://boards.greenhouse.io/acmee/jobs/123",
        first_published: new Date().toISOString(),
      },
    ],
  });

// --- P1: a read shaped by one role is never served to a search for another ---

for (const source of ["bamboohr", "jobvite", "pinpoint"] as const) {
  test(`${source}: a search gives the same answer with a warm cache from another role as with a cold one`, async () => {
    halfPastMidnight();
    const titles = ["Actuary", "Designer"];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.endsWith("/careers/list")) {
        return Response.json({ result: titles.map((jobOpeningName, k) => ({ id: k + 1, jobOpeningName })) });
      }
      if (url.endsWith("/postings.json")) {
        return Response.json({
          data: titles.map((title, k) => ({ url: `https://acmee.pinpointhq.com/postings/${k + 1}`, title })),
        });
      }
      if (url.endsWith("/acmee")) {
        return new Response(titles.map((title, k) => `<a href="/acmee/job/o${k + 1}">${title}</a>`).join(""));
      }
      const old = /2(?:\/detail)?$/.test(url);
      const datePosted = old ? "2026-01-01" : "2026-12-21";
      return source === "bamboohr"
        ? Response.json({ result: { jobOpening: { datePosted } } })
        : new Response(ld({ title: titles[Number(old)], datePosted }));
    }) as typeof fetch;
    const search = async (role: string) =>
      (await catalogSweep({ roles: [role], exhaustive: true, freshness_hours: 24 }, [board(source)])).jobs.map((j) => [
        j.title,
        j.posted_at,
      ]);
    assert.equal((await search("Actuary")).length, 1);
    const warm = await search("Designer");
    resetBoardCache();
    const cold = await search("Designer");
    assert.deepEqual(cold, []);
    assert.deepEqual(warm, cold);
  });
}

// --- P1: every role the caller wrote is kept ---

for (const role of ["Intern", "看護師"]) {
  test(`a search for "${role}" does not return unrelated jobs`, async () => {
    globalThis.fetch = (async () => greenhouse("Dentist")) as typeof fetch;
    const result = await expandBoards({ boards: [board("greenhouse")], roles: [role] });
    assert.deepEqual(
      result.jobs.map((j) => j.title),
      [],
    );
  });
}

test("widening keeps each title the caller asked for", () => {
  assert.ok(titleMatches("Product Manager", widenRoles(["Senior Product Manager", "Product Manager"])));
  assert.ok(titleMatches("C# Developer", widenRoles(["C++ Developer", "C# Developer"])));
  assert.deepEqual(widenRoles(["Intern"]), ["Intern"]);
});

// --- P1: a calendar day never passes a one-hour window ---

test("a Workable day written as midnight cannot pass a one-hour window", async () => {
  halfPastMidnight();
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).includes("/api/v2/")
      ? Response.json({ title: "Actuary", published: "2026-12-21T00:00:00.000Z", state: "published" })
      : new Response("<h1>Actuary</h1>")) as typeof fetch;
  const urls = ["https://apply.workable.com/acmee/j/AABBCCDDEE/"];
  const day = await verifyJobs({ urls, freshness_hours: 24 });
  assert.equal(day.jobs.length, 1);
  assert.equal(day.jobs[0]!.posted_at, "2026-12-21");
  const hour = await verifyJobs({ urls, freshness_hours: 1 });
  assert.deepEqual(
    hour.jobs.map((j) => j.posted_at),
    [],
  );
});

test("a Workday day found only on the detail page cannot pass a one-hour window", async () => {
  halfPastMidnight();
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/jobs")
      ? Response.json({ total: 1, jobPostings: [{ title: "Actuary", externalPath: "/job/Chicago/Actuary_R12121" }] })
      : Response.json({ jobPostingInfo: { startDate: "2026-12-21" } })) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "acmee.wd1/Careers" }],
    roles: ["Actuary"],
    freshness_hours: 1,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.posted_at),
    [],
  );
});

// --- P2: a dead Jobvite posting stays out ---

test("a Jobvite listing whose own page returned 404 is left out", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/acmee")
      ? new Response('<a href="/acmee/job/ohhh">Actuary</a>')
      : new Response("", { status: 404 })) as typeof fetch;
  const result = await expandBoards({ boards: [board("jobvite")], roles: ["Actuary"] });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    [],
  );
});

// --- P2: the bounded catalog leg widens at the caller's breadth ---

test("a bounded find_jobs accepts SDET for QA at near breadth on the catalog", async () => {
  globalThis.fetch = (async () => greenhouse("SDET")) as typeof fetch;
  const result = await findJobs(
    { roles: ["QA"], sources: ["greenhouse"], role_breadth: "near" },
    {
      provider: { name: "stub", search: async () => [] },
      skipLiveness: true,
      sweep: (input) => catalogSweep(input, [board("greenhouse")]),
    },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["SDET"],
  );
});

// --- P2: Lever EU postings are read from the EU instance ---

test("a Lever EU posting is read from its own region rather than declared closed", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    calls.push(url);
    if (url.includes("api.lever.co")) return new Response("", { status: 404 });
    if (url.includes("api.eu.lever.co")) return Response.json({ text: "Actuary", createdAt: Date.now() - 3000 });
    return new Response("<h1>Actuary</h1>");
  }) as typeof fetch;
  const euro = await verifyJobs({ urls: ["https://jobs.eu.lever.co/acmee/b33161f0-1879-40c6-918a-4894fd8f0119"] });
  assert.equal(euro.jobs[0]?.title, "Actuary", JSON.stringify({ calls, rejected: euro.rejected }));
});

test("a Lever board on the EU instance is read through expand_boards", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("//api.lever.co/")) return new Response("", { status: 404 });
    return Response.json([
      {
        text: "Actuary",
        createdAt: Date.now() - 3000,
        hostedUrl: "https://jobs.eu.lever.co/acmee/b33161f0-1879-40c6-918a-4894fd8f0119",
      },
    ]);
  }) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "lever", token: "acmee" }], roles: ["Actuary"] });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Actuary"],
  );
});
