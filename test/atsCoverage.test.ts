import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { expandBoards, parseJoinPostedAt } from "../src/core/expandBoards.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { catalogBoards } from "../src/core/catalog.js";
import { sweepSlicePreview } from "../src/core/catalogSweep.js";
import { urlOf } from "./helpers/urlOf.js";
import type { FindJobsInput } from "../src/core/types.js";

/** Regression tests for review 0.4.7 findings 5, 10, 11 and 12: readers keep what they cannot finish, and a plan says what it will really read. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();

// Finding 5: Rippling keeps every listing and spends its date budget on the caller's titles.

function ripplingBoard(count: number, matchAt: number, detail: "refuse" | "date") {
  const listing = Array.from({ length: count }, (_, i) => ({
    uuid: `u${i}`,
    name: i === matchAt ? "QA Engineer" : `Manager ${i}`,
    url: `https://ats.rippling.com/fixture/jobs/u${i}`,
    workLocation: { label: "Remote" },
  }));
  const details: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("api.rippling.com")) return Response.json(listing);
    details.push(url);
    if (detail === "refuse") return new Response("Denied", { status: 403 });
    return new Response(`<script>{"createdOn":"${NOW}"}</script>`);
  }) as typeof fetch;
  return details;
}

test("a Rippling match past the 40th listing is still found", async () => {
  ripplingBoard(45, 44, "date");
  const result = await expandBoards({
    boards: [{ source: "rippling", token: "cov-45" }],
    roles: ["QA Engineer"],
    widen_roles: false,
    limit: 0,
    max_age_ms: 0,
  });
  assert.equal(result.meta.postings_seen, 45, "every listing is counted");
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["QA Engineer"],
  );
  assert.ok(result.jobs[0]!.posted_at, "the match was dated first");
});

test("Rippling listings past the date budget stay, undated, and the cut is stated", async () => {
  const details = ripplingBoard(45, -1, "date");
  const result = await expandBoards({
    boards: [{ source: "rippling", token: "cov-budget" }],
    limit: 0,
    max_age_ms: 0,
  });
  assert.equal(result.meta.postings_seen, 45);
  assert.equal(details.length, 40, "the detail budget still bounds requests");
  assert.equal(result.jobs.length, 45, "jobs 41 to 45 are kept");
  assert.equal(result.jobs.filter((j) => !j.posted_at).length, 5);
  assert.ok(
    result.warnings.some((w) => /limit of 40 date lookups/.test(w)),
    JSON.stringify(result.warnings),
  );
});

test("a strict undated policy says matches were dropped because their date page refused", async () => {
  ripplingBoard(45, 44, "refuse");
  const result = await expandBoards({
    boards: [{ source: "rippling", token: "cov-strict" }],
    roles: ["QA Engineer"],
    widen_roles: false,
    include_undated: false,
    limit: 0,
    max_age_ms: 0,
  });
  assert.equal(result.jobs.length, 0);
  assert.ok(
    result.warnings.some((w) => /include_undated is false/.test(w) && /1 refused/.test(w)),
    JSON.stringify(result.warnings),
  );
});

// Finding 11: JOIN reports partial reads, dates the job itself, and reads its stated pay and remote fields.

const joinPage = (items: object[], pageCount = 1) =>
  `<script type="application/json" id="island-page-data">${JSON.stringify({
    pageData: { jobs: { items, pagination: { pageCount } } },
  })}</script>`;

test("a JOIN board whose later page cannot be read is reported as partly read", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.endsWith("?page=2")) return new Response("<html>new markup</html>");
    return new Response(joinPage([{ idParam: "12345-qa", title: "QA Engineer", createdAt: NOW }], 2));
  }) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "cov-partial" }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1);
  assert.ok(
    result.warnings.some((w) => /cov-partial/.test(w) && /part/i.test(w)),
    JSON.stringify(result.warnings),
  );
});

test("a JOIN board past the page limit says it stopped", async () => {
  let pages = 0;
  globalThis.fetch = (async () => {
    pages++;
    return new Response(joinPage([{ idParam: `${pages}0000-qa`, title: "QA Engineer", createdAt: NOW }], 30));
  }) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "cov-cap" }], max_age_ms: 0, limit: 0 });
  assert.equal(pages, 20);
  assert.ok(
    result.warnings.some((w) => /cov-cap/.test(w) && /20/.test(w)),
    JSON.stringify(result.warnings),
  );
});

test("a JOIN detail page is dated by the job, never by the company", () => {
  const early = "2018-05-01T00:00:00.000Z";
  const island = (data: object) =>
    `<script type="application/json" id="island-page-data">${JSON.stringify({ pageData: data })}</script>`;
  assert.equal(parseJoinPostedAt(island({ company: { createdAt: early }, job: { createdAt: NOW } })), NOW);
  assert.notEqual(
    parseJoinPostedAt(
      `<script>${JSON.stringify({ company: { createdAt: early }, job: { datePosted: NOW } })}</script>`,
    ),
    early,
  );
  const ld = `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", datePosted: NOW })}</script>`;
  assert.equal(parseJoinPostedAt(island({ company: { createdAt: early } }) + ld), NOW);
});

test("JOIN's remoteType and stated pay range are read", async () => {
  globalThis.fetch = (async () =>
    new Response(
      joinPage([
        {
          idParam: "98765-qa",
          title: "QA Engineer",
          createdAt: NOW,
          remoteType: "REMOTE",
          salaryAmountFrom: 90000,
          salaryAmountTo: 120000,
        },
      ]),
    )) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "cov-fields" }], max_age_ms: 0 });
  const [job] = result.jobs;
  assert.equal(job!.remote, true);
  assert.match(job!.salary ?? "", /90,000/);
  assert.match(job!.salary ?? "", /120,000/);
});

// Finding 10: the plan's catalog step and the automatic sweep describe the same search.

const noStart = () => ({ id: "s", status: "running" as const });

test("a plan whose sweep is running does not also hand out a narrower manual catalog step", () => {
  const plan = runPlanSearch({ roles: ["QA Engineer"], full_sweep: true }, { startFullSweep: noStart });
  assert.equal(plan.catalog, undefined);
  assert.ok(plan.guidance.some((g) => /sweep/i.test(g) && /catalog/i.test(g)));
});

for (const sources of [["greenhouse"], ["GreenHouse", "Lever"]]) {
  test(`a plan-only catalog step reads the slice a sweep would for ${sources.join(", ")}`, () => {
    const input: FindJobsInput = { roles: ["QA Engineer"], sources, full_sweep: false };
    const plan = runPlanSearch(input);
    assert.ok(plan.catalog);
    const manual = catalogBoards({ ...plan.catalog.filter, allow_unfiltered: true }).total;
    const swept = sweepSlicePreview({ sources: sources.map((s) => s.toLowerCase()), roles: ["QA Engineer"] }).boards;
    assert.equal(manual, swept);
  });
}

test("a plan-only default catalog step says it is narrower than a sweep and when paging stops", () => {
  const plan = runPlanSearch({ roles: ["QA Engineer"], full_sweep: false });
  assert.ok(plan.catalog);
  const text = `${plan.catalog.why} ${plan.catalog.then}`;
  assert.match(text, /narrower|four|timestamp/i);
  assert.match(text, /industry/);
  assert.match(text, /next_offset/);
});

// Finding 12: a source list that selects nothing starts nothing.

test("a misspelt only source starts no sweep and names the typo", () => {
  let started = 0;
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["ghreenhouse"], full_sweep: true },
    {
      startFullSweep: () => {
        started++;
        return noStart();
      },
    },
  );
  assert.equal(started, 0);
  assert.equal(plan.full_sweep, false);
  assert.equal(plan.searches.length, 0, "no searches on platforms nobody named");
  assert.ok(plan.guidance.some((g) => g.includes("ghreenhouse")));
});

test("a mixed source list runs only the known sources and names the ignored ones", () => {
  const seen: FindJobsInput[] = [];
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["greenhouse", "ghreenhouse"], full_sweep: true },
    {
      startFullSweep: (input) => {
        seen.push(input);
        return noStart();
      },
    },
  );
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.sources, ["greenhouse"]);
  assert.ok(plan.guidance.some((g) => g.includes("ghreenhouse")));
});

for (const [token, tool] of [
  ["bluesky", "board_refresh"],
  ["career-page", "expand_career_page"],
] as const) {
  test(`naming only ${token} starts no sweep and says what to do instead`, () => {
    let started = 0;
    const plan = runPlanSearch(
      { roles: ["QA Engineer"], sources: [token], full_sweep: true },
      {
        startFullSweep: () => {
          started++;
          return noStart();
        },
      },
    );
    assert.equal(started, 0);
    assert.ok(
      plan.guidance.some((g) => g.includes(tool)),
      JSON.stringify(plan.guidance),
    );
  });
}
