import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { boardFromUrl, expandBoards } from "../src/core/expandBoards.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { adjacentRoles, queryRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the ninth staff review, ported from the reviewer's own regression file: Workday's strict filter ran before the detail page, Jobvite took the first record on a page, Lever EU boards depended on the global API, Ashby bare days looked fresh to the hour, and near plans suggested broad titles. */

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

// --- P2: Workday's strict filter waits for the detail page ---

const workday = (detailDate: string | null) =>
  (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/jobs")
      ? Response.json({ total: 1, jobPostings: [{ title: "Actuary", externalPath: "/job/Chicago/Actuary_R12121" }] })
      : Response.json({ jobPostingInfo: detailDate ? { startDate: detailDate } : {} })) as typeof fetch;
const workdayOptions = {
  boards: [{ source: "workday" as const, token: "acmee.wd1/Careers" }],
  roles: ["Actuary"],
  freshness_hours: 24,
};

test("Workday: a strict search keeps a job whose detail page dates it inside the window", async () => {
  halfPastMidnight();
  globalThis.fetch = workday("2026-12-21");
  const any = await expandBoards(workdayOptions);
  assert.equal(any.jobs[0]?.posted_at, "2026-12-21");
  const strict = await expandBoards({ ...workdayOptions, include_undated: false });
  assert.equal(strict.jobs[0]?.posted_at, "2026-12-21", JSON.stringify(strict.warnings));
});

test("Workday: a strict search drops a job whose detail page dates it outside the window", async () => {
  halfPastMidnight();
  globalThis.fetch = workday("2026-11-01");
  const strict = await expandBoards({ ...workdayOptions, include_undated: false });
  assert.deepEqual(
    strict.jobs.map((j) => j.title),
    [],
  );
});

test("Workday: a strict search drops a job neither page dates, and the default keeps it undated", async () => {
  halfPastMidnight();
  globalThis.fetch = workday(null);
  const strict = await expandBoards({ ...workdayOptions, include_undated: false });
  assert.deepEqual(
    strict.jobs.map((j) => j.title),
    [],
  );
  const any = await expandBoards(workdayOptions);
  assert.deepEqual(
    any.jobs.map((j) => [j.title, j.posted_at]),
    [["Actuary", null]],
  );
});

// --- P2: Jobvite reads the posting's own record ---

const jobviteLd = (id: string, title: string, datePosted: string) =>
  `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", url: `https://jobs.jobvite.com/acmee/job/${id}`, title, datePosted })}</script>`;

for (const order of ["another job's record first", "another job's record last"] as const) {
  test(`Jobvite takes the title and date of the requested posting, with ${order}`, async () => {
    const today = new Date().toISOString();
    const records = [jobviteLd("oTwo", "Dentist", "2025-01-01"), jobviteLd("oOne", "Actuary", today)];
    if (order === "another job's record last") records.reverse();
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      urlOf(input).endsWith("/acmee")
        ? new Response('<a href="/acmee/job/oOne">Actuary</a>')
        : new Response(`${records[0]}<h1>Actuary</h1>${records[1]}`)) as typeof fetch;
    const verified = await verifyJobs({ urls: ["https://jobs.jobvite.com/acmee/job/oOne"] });
    assert.equal(verified.jobs[0]?.title, "Actuary");
    const result = await expandBoards({ boards: [{ source: "jobvite", token: "acmee" }], roles: ["Actuary"] });
    assert.deepEqual(
      result.jobs.map((j) => [j.title, j.posted_at?.slice(0, 10)]),
      [["Actuary", today.slice(0, 10)]],
      JSON.stringify(result.warnings),
    );
  });
}

test("Jobvite keeps the board title when the page has no record for the posting", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/acmee")
      ? new Response('<a href="/acmee/job/oOne">Actuary</a>')
      : new Response(jobviteLd("oTwo", "Dentist", "2025-01-01"))) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "jobvite", token: "acmee" }], roles: ["Actuary"] });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.posted_at]),
    [["Actuary", null]],
  );
});

// --- P2: Lever's region is kept from the link to the read ---

const euPosting = "https://jobs.eu.lever.co/acmee/b33161f0-1879-40c6-918a-4894fd8f0119";

test("a Lever EU link reads its board on the EU instance even when the global API refuses", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(urlOf(input));
    return urlOf(input).includes("//api.eu.lever.co/")
      ? Response.json([{ text: "Actuary", createdAt: Date.now() - 3000, hostedUrl: euPosting }])
      : new Response("", { status: 403 });
  }) as typeof fetch;
  const result = await expandBoards({ urls: [euPosting], roles: ["Actuary"] });
  assert.equal(result.jobs[0]?.title, "Actuary", JSON.stringify({ calls, warnings: result.warnings }));
  assert.ok(!calls.some((url) => url.includes("//api.lever.co/")), "a stated region is read there alone");
});

test("a Lever board with no stated region tries the EU instance after any global failure", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).includes("//api.eu.lever.co/")
      ? Response.json([{ text: "Actuary", createdAt: Date.now() - 3000, hostedUrl: euPosting }])
      : new Response("", { status: 403 })) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "lever", token: "acmee" }], roles: ["Actuary"] });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Actuary"],
  );
});

test("a Lever EU link states its region, and an ordinary one stays as it was", () => {
  assert.deepEqual(boardFromUrl(euPosting), { source: "lever", token: "acmee", region: "eu" });
  assert.deepEqual(boardFromUrl("https://jobs.lever.co/acmee/b33161f0-1879-40c6-918a-4894fd8f0119"), {
    source: "lever",
    token: "acmee",
  });
});

// --- P3: an Ashby bare day stays a day ---

test("an Ashby date with no time cannot pass a one-hour window on either path", async () => {
  halfPastMidnight();
  const url = "https://jobs.ashbyhq.com/acmee/b33161f0-1879-40c6-918a-4894fd8f0119";
  globalThis.fetch = (async () =>
    Response.json({
      jobs: [{ title: "Actuary", publishedAt: "2026-12-21", id: url.split("/").at(-1), jobUrl: url }],
    })) as typeof fetch;
  const board = await expandBoards({ boards: [{ source: "ashby", token: "acmee" }], freshness_hours: 1 });
  const verified = await verifyJobs({ urls: [url], freshness_hours: 1, require_live: false });
  assert.deepEqual(
    [...board.jobs, ...verified.jobs].map((j) => [j.posted_at, j.freshness_confidence]),
    [],
  );
  const day = await verifyJobs({ urls: [url], freshness_hours: 24, require_live: false });
  assert.deepEqual(
    day.jobs.map((j) => [j.posted_at, j.freshness_confidence]),
    [["2026-12-21", "medium"]],
  );
});

// --- P3: plan suggestions stay at the caller's breadth ---

test("a near QA plan suggests exactly the near titles the sweep widens to", () => {
  const plan = runPlanSearch(
    { roles: ["QA"], role_breadth: "near", sources: ["ashby"], full_sweep: true },
    { catalog: [], startFullSweep: () => ({ id: "s", status: "running" }) },
  );
  assert.ok(!plan.suggested_adjacent_roles.includes("Test Engineer"), JSON.stringify(plan.suggested_adjacent_roles));
  // Match-only titles (variants and leadership) are left to the sweep's matching, not suggested as searches.
  const adjacent = adjacentRoles(["QA"], "near");
  assert.deepEqual(
    plan.suggested_adjacent_roles,
    queryRoles(["QA", ...adjacent], ["QA"]).filter((title) => adjacent.includes(title)),
  );
});
