import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { parseJobPostingJsonLd } from "../src/enrich/page.js";
import { expandBoards, type BoardRef } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { checkLiveness } from "../src/core/liveness.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { createSweepRunner, sweepInputFromFindJobs } from "../src/core/sweepRunner.js";
import type { FindJobsInput, Job } from "../src/core/types.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { isHidden } from "../src/mcp/toolSurface.js";
import { relativeAge, renderReport } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

const guard = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = guard;
});

const roles = ["Product Manager"];
const url = "https://example.org/careers/jobs/222222";
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const serve = (html: string) => {
  globalThis.fetch = async () => new Response(html, { headers: { "content-type": "text/html" } });
};
const posting = (link: string | undefined, title: string, hours: number) => ({
  "@type": "JobPosting",
  ...(link ? { url: link } : {}),
  title,
  datePosted: hoursAgo(hours),
  hiringOrganization: { name: "Acme" },
});
const ld = (...items: unknown[]) => `<script type="application/ld+json">${JSON.stringify(items)}</script>`;
const other = "https://example.org/careers/jobs/111111";

test("a posting never takes its date from another job on its page", async () => {
  serve(ld(posting(other, "Financial Analyst", 2), posting(url, "QA Engineer", 300)));
  const strict = await verifyJobs({ urls: [{ url, title: "QA Engineer" }], freshness_hours: 24, drop_undated: true });
  assert.deepEqual(strict.jobs, []);
  const any = await verifyJobs({ urls: [url], freshness_hours: 0 });
  assert.equal(any.jobs[0]?.title, "QA Engineer");
  assert.equal(any.jobs[0]?.link_status, "confirmed");
});

test("a page whose markup describes only another job lends neither its date nor its confirmation", async () => {
  serve(`<h1>Open roles</h1>${ld(posting(other, "Financial Analyst", 2))}`);
  const { jobs } = await verifyJobs({ urls: [{ url, title: "QA Engineer" }], freshness_hours: 0 });
  assert.deepEqual(
    jobs.map((j) => [j.title, j.posted_at, j.link_status]),
    [["QA Engineer", null, "unconfirmed"]],
  );
});

test("markup that names no link is read when it can only be this posting", () => {
  const page = (...items: unknown[]) => ld(...items);
  const title = (html: string) => parseJobPostingJsonLd(html, [url])?.title;
  assert.equal(title(page(posting(undefined, "QA Engineer", 5))), "QA Engineer");
  assert.equal(title(page(posting(undefined, "QA Engineer", 5), posting(undefined, "Nurse", 5))), undefined);
  const headed = `<title>Nurse - Acme</title>${page(posting(undefined, "QA Engineer", 5), posting(undefined, "Nurse", 5))}`;
  assert.equal(title(headed), "Nurse");
  // An employer's own page can state the link of the board it is embedded from.
  assert.equal(title(page(posting("https://jobs.lever.co/acme/abc", "QA Engineer", 5))), "QA Engineer");
});

for (const [name, html] of [
  ["a sign-in page", "<title>Sign in</title><h1>Please log in to continue</h1>"],
  ["a challenge page", "<title>Just a moment...</title><p>Checking your browser</p>"],
  ["an empty application shell", '<title>Careers</title><div id="root"></div>'],
] as const) {
  test(`${name} does not confirm a job`, async () => {
    serve(html);
    const { jobs } = await verifyJobs({ urls: [{ url, title: "QA Engineer" }] });
    assert.deepEqual(
      jobs.map((j) => [j.title, j.link_status, /sign|moment/i.test(j.company)]),
      [["QA Engineer", "unconfirmed", false]],
    );
  });
}

test("a page that shows the job confirms it, even with a sign-in link or an unusual title", async () => {
  serve("<title>QA Engineer &amp; Analyst | Acme</title><a>Sign in</a><h1>QA Engineer &amp; Analyst</h1>");
  assert.deepEqual(await checkLiveness(url, "QA Engineer & Analyst"), { live: true, finalUrl: url });
  serve("<title>Login Support Specialist</title><h1>Login Support Specialist</h1>");
  assert.equal((await checkLiveness(url, "Login Support Specialist")).blocked, undefined);
});

test("a Dayforce posting is read from the data its page is drawn from, never from its generic title", async () => {
  const link = "https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/13930/apply";
  const jobData = {
    jobPostingId: 13930,
    jobTitle: "Demand Planner",
    postingStartTimestampUTC: "2026-12-18T05:00:00+00:00",
    postingLocations: [{ formattedAddress: "Chicago, IL, USA" }],
  };
  const page = (data: object) =>
    `<title>Apply | Dayforce Jobs</title><meta property="og:title" content="Apply | Dayforce Jobs"/><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: data } })}</script>`;
  serve(page({ jobData }));
  const read = await verifyJobs({ urls: [link], freshness_hours: 0 });
  assert.deepEqual(
    read.jobs.map((j) => [j.title, j.company, j.location, j.posted_at, j.link_status]),
    [["Demand Planner", "Acme", "Chicago, IL, USA", "2026-12-18", "confirmed"]],
  );
  serve(page({}));
  const shell = await verifyJobs({ urls: [link], freshness_hours: 0 });
  assert.deepEqual(shell.jobs, []);
  assert.match(shell.rejected[0]?.reason ?? "", /no job posting could be read/);
});

const board = (name: string): BoardRef => ({ source: "workday", token: `${name}.wd5/careers` });
const listing = (id: number, title = roles[0]!) => ({
  title,
  externalPath: `/job/Chicago/JR${id}`,
  locationsText: "Chicago",
  postedOn: "Posted Today",
});
const detail = (info: object) => Response.json({ jobPostingInfo: info });

for (const remoteId of ["JR101", "JR102"]) {
  test(`same-label Workday jobs are told apart before they are grouped (${remoteId} remote)`, async () => {
    globalThis.fetch = async (input) =>
      urlOf(input).includes("/job/")
        ? detail({ remoteType: urlOf(input).endsWith(remoteId) ? "Remote" : "Hybrid" })
        : Response.json({ total: 2, jobPostings: [listing(101), listing(102)] });
    const { jobs } = await expandBoards({
      boards: [board(`group${remoteId.toLowerCase()}`)],
      roles,
      remote: true,
      limit: 0,
      defer_salary: true,
    });
    assert.deepEqual(
      jobs.flatMap((j) => [j.apply_url, ...(j.alternate_urls ?? [])]).map((u) => u.split("/").at(-1)),
      [remoteId],
    );
  });
}

/** A Workday board of `size` postings whose last one matches; like the real API, only the first page states the total. */
function workdayBoard(size: number) {
  globalThis.fetch = async (input, init) => {
    if (urlOf(input).includes("/job/")) return detail({ remoteType: "Remote" });
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    const jobPostings = Array.from({ length: Math.max(0, Math.min(20, size - offset)) }, (_, i) =>
      listing(offset + i, offset + i === size - 1 ? roles[0] : "Mechanic"),
    );
    return Response.json({ total: offset ? 0 : size, jobPostings });
  };
}

test("a Workday board is read past its second page", async () => {
  workdayBoard(95);
  const result = await expandBoards({ boards: [board("ninetyfive")], roles, defer_salary: true });
  assert.equal(result.meta.postings_seen, 95);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.meta.boards_partial, undefined);
});

test("a Workday board longer than the reader's limit is reported as read in part", async () => {
  // The ceiling is 50,000 postings, so this sets a lower one rather than serving 2,500 pages.
  process.env.BJS_WORKDAY_MAX_POSTINGS = "200";
  workdayBoard(201);
  let state: string | undefined;
  const run = createSweepRunner(
    { roles, sources: ["workday"], exhaustive: true },
    { catalog: [{ ...board("longboard"), name: "Review", industry: "", country: "" }] },
  );
  try {
    await run({
      onJob: () => {},
      onRevise: () => {},
      onProgress: () => {},
      onWarning: () => {},
      onLeg: (id, _label, update) => {
        if (id === "catalog") state = update.state;
      },
    });
  } finally {
    delete process.env.BJS_WORKDAY_MAX_POSTINGS;
  }
  assert.equal(state, "capped");
});

test("a date known only to the day stays a day", async () => {
  globalThis.fetch = async (input) =>
    urlOf(input).includes("/job/")
      ? detail({ remoteType: "Remote" })
      : Response.json({ total: 1, jobPostings: [listing(42)] });
  const { jobs } = await expandBoards({ boards: [board("dayonly")], roles, defer_salary: true });
  assert.match(jobs[0]?.posted_at ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotMatch(renderReport({ jobs, now: Date.now(), window: "1" }), /\d+[mh] ago/);
  const now = Date.parse("2026-12-19T15:00:00Z");
  assert.deepEqual(
    ["2026-12-19", "2026-12-18", "2026-12-16", "2026-12-20", "2026-12-19T12:00:00Z"].map((d) => relativeAge(d, now)),
    ["today", "yesterday", "3d ago", "today", "3h ago"],
  );
});

function sharedStore() {
  const store = new InMemorySweepStore();
  return (input: FindJobsInput) => store.start(sweepInputFromFindJobs(input), async () => new Promise(() => {}));
}

test("a sweep is shared by every request that means the same search", async () => {
  const startFullSweep = sharedStore();
  const first = runPlanSearch({ roles, full_sweep: true }, { startFullSweep }).sweep_id;
  assert.ok(first);
  for (const same of [
    { roles, freshness_hours: 24 },
    { roles: ["product manager"], exclude: [] },
    { roles, catalog_country: " " },
  ]) {
    assert.equal(runPlanSearch({ ...same, full_sweep: true }, { startFullSweep }).sweep_id, first);
  }
  const found = await findJobs(
    { roles, full_sweep: true },
    { startFullSweep, provider: { name: "offline", minIntervalMs: 0, search: async () => [] } },
  );
  assert.equal(found.meta.sweep?.id, first);
  const narrower = runPlanSearch({ roles, full_sweep: true, sources: ["ashby"] }, { startFullSweep }).sweep_id;
  assert.notEqual(narrower, first);
});

test("plan_search starts no sweep unless asked, says how to, and a running one can be cancelled", () => {
  let started = 0;
  const startFullSweep = () => {
    started++;
    return { id: "x", status: "running" as const };
  };
  const plan = runPlanSearch({ roles }, { startFullSweep });
  assert.equal(started, 0);
  assert.equal(plan.full_sweep, false);
  assert.equal(plan.sweep_id, undefined);
  assert.match(plan.guidance.join(" "), /full_sweep: true/);
  assert.equal(isHidden("cancel_sweep", {}), false);
});

const greenhouse = "https://job-boards.greenhouse.io/acme/jobs/555555";

test("web results follow the same title rules as board reads", async () => {
  const title = "Product Marketing Manager";
  const item = {
    id: 555555,
    title,
    company_name: "Acme",
    absolute_url: greenhouse,
    location: { name: "Chicago" },
    first_published: new Date().toISOString(),
  };
  globalThis.fetch = async (input) => {
    const request = urlOf(input);
    if (!request.includes("boards-api.greenhouse.io")) return new Response(`<h1>${title}</h1>Apply now`);
    return Response.json(request.includes("/jobs/555555") ? item : { jobs: [item] });
  };
  const hit = { url: greenhouse, title, source: "greenhouse", snippet: "Work with the Product Manager." };
  const provider = { name: "offline", search: async () => [hit] };
  const result = await findJobs({ roles, sources: ["greenhouse"], use_catalog: false }, { provider });
  assert.deepEqual(result.jobs, []);
});

test("find_jobs stops web searching at its time limit, keeps what it found and says what it skipped", async () => {
  let asked = 0;
  const provider = {
    name: "slow",
    concurrency: 1,
    minIntervalMs: 0,
    search: async () => {
      asked++;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return [];
    },
  };
  const job: Job = {
    id: "1",
    title: "Product Manager",
    company: "Acme",
    location: "Chicago",
    remote: false,
    posted_at: hoursAgo(2),
    freshness_confidence: "high",
    source: "workable",
    apply_url: "https://apply.workable.com/acme/j/ABCDEF1234/",
    snippet: "",
    salary: null,
  };
  const result = await findJobs(
    { roles, search_budget_ms: 150 },
    {
      provider,
      skipLiveness: true,
      vendorSearch: async () => ({
        jobs: [job],
        boards: [],
        warnings: [],
        meta: { queries: 1, platforms: ["workable"], elapsed_ms: 1, exhausted: true } as never,
      }),
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: { pages: [], unverified_urls: [] } as never,
      }),
      sweep: async () => ({ jobs: [], warnings: [], skipped: [], meta: {} as never }),
    },
  );
  assert.ok(asked < 10, `ran ${asked} searches`);
  assert.equal(result.jobs.length, 1);
  assert.match(result.warnings.join(" "), /Ran \d+ of \d+ web searches/);
});

test("find_jobs returns jobs it had no time to check as unchecked, not as dead or missing", async () => {
  const search = async () => [{ url: greenhouse, title: "Product Manager", source: "greenhouse", snippet: "" }];
  globalThis.fetch = async (input, init) => {
    const request = urlOf(input);
    const item = { id: 555555, title: "Product Manager", absolute_url: greenhouse, first_published: hoursAgo(1) };
    if (request.includes("boards-api")) return Response.json(request.includes("/555555") ? item : { jobs: [item] });
    return new Promise((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error)),
    );
  };
  const result = await findJobs(
    { roles, sources: ["greenhouse"], use_catalog: false },
    { provider: { name: "offline", search }, totalBudgetMs: 400 },
  );
  assert.equal(result.jobs.length, 1);
  assert.notEqual(result.jobs[0]?.link_status, "confirmed");
});

test("a country typed into a role is named as a place in the plan and the board read", async () => {
  const plan = runPlanSearch({ roles: ["cloud engineer usa"] });
  assert.match(plan.guidance.join("\n"), /Read "usa" in "cloud engineer usa" as a place/);
  globalThis.fetch = (async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })) as typeof fetch;
  const read = await expandBoards({ boards: [{ source: "greenhouse", token: "acme" }], roles: ["cloud engineer usa"] });
  assert.ok(
    read.warnings.some((w) => /Read "usa" in "cloud engineer usa" as a place/.test(w)),
    read.warnings.join("\n"),
  );
});

test("a sweep plan never tells the caller to run a catalog step or to stop at a handful of jobs", () => {
  const startFullSweep = () => ({ id: "s", status: "running" as const });
  const guidance = runPlanSearch({ roles, full_sweep: true }, { startFullSweep }).guidance.join("\n");
  assert.match(guidance, /No catalog_boards step/);
  assert.doesNotMatch(guidance, /Run the `catalog` slice/);
  assert.doesNotMatch(guidance, /Stop once you have/);
});

test("a plan's stopping point says to keep going when the user wants every job", () => {
  const guidance = runPlanSearch({ roles }).guidance.join("\n");
  assert.match(guidance, /Stop once you have 25 verified postings/);
  assert.match(guidance, /as many as possible/);
});

test("starting or offering a sweep says roughly how long it takes", () => {
  const startFullSweep = () => ({ id: "s", status: "running" as const });
  const rows = Array.from({ length: 51_000 }, (_, i) => ({
    source: "greenhouse" as const,
    token: `b${i}`,
    name: "",
    industry: "",
    country: "",
  }));
  const started = runPlanSearch({ roles, full_sweep: true }, { startFullSweep, catalog: rows }).guidance.join("\n");
  assert.match(started, /roughly 51 minutes/);
  const offered = runPlanSearch({ roles }, { catalog: rows }).guidance.join("\n");
  assert.match(offered, /roughly 51 minutes/);
});
