import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test, { afterEach } from "node:test";
import { jobsFromCareerPage } from "../src/core/careerPage.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { isGatePage, parseJobPostingJsonLd } from "../src/enrich/page.js";
import { countInWindow, pickWindow } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

const guard = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = guard;
});

const url = "https://example.org/jobs/qa-engineer";
const title = "QA Engineer";
const ld = (...data: unknown[]) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const posting = (link: string | undefined, name: string, more: object = {}) => ({
  "@type": "JobPosting",
  ...(link ? { url: link } : {}),
  title: name,
  datePosted: new Date(Date.now() - 3_600_000).toISOString(),
  hiringOrganization: { name: "Acme" },
  ...more,
});
const accountant = "https://example.org/jobs/accountant";
const serve = (html: string, landed?: string) => {
  globalThis.fetch = async () => {
    const response = new Response(html, { headers: { "content-type": "text/html" } });
    if (landed) Object.defineProperty(response, "url", { value: landed });
    return response;
  };
};

for (const [name, html] of [
  ["a link to another job's slug", `<h1>QA Engineer</h1>${ld(posting(accountant, "Accountant"))}`],
  ["no link, under another job's heading", `<h1>QA Engineer</h1>${ld(posting(undefined, "Accountant"))}`],
  [
    "a shared main page that is this one",
    `<h1>QA Engineer</h1>${ld(posting(accountant, "Accountant", { mainEntityOfPage: url }))}`,
  ],
  [
    "a canonical link to the other job",
    `<link rel="canonical" href="${accountant}"><h1>QA Engineer</h1>${ld(posting(accountant, "Accountant"))}`,
  ],
  ["this page's link but another job's name", `<h1>QA Engineer</h1>${ld(posting(url, "Accountant"))}`],
] as const) {
  test(`markup for a different job is not read as this one: ${name}`, async () => {
    serve(html);
    for (const entry of [{ url, title }, url]) {
      const { jobs } = await verifyJobs({ urls: [entry], freshness_hours: 0 });
      assert.deepEqual(
        jobs.filter((j) => j.title === "Accountant" || j.posted_at !== null),
        [],
      );
    }
  });
}

test("a link that now leads to another job's page does not take on that job", async () => {
  serve(
    `<title>Accountant</title><meta property="og:title" content="Accountant"><h1>Accountant</h1>${ld(posting(accountant, "Accountant"))}`,
    accountant,
  );
  const { jobs } = await verifyJobs({ urls: [{ url, title }], freshness_hours: 0 });
  assert.deepEqual(
    jobs.map((j) => [j.title, j.posted_at, j.link_status]),
    [["QA Engineer", null, "unconfirmed"]],
  );
  assert.deepEqual((await verifyJobs({ urls: [url], freshness_hours: 0 })).jobs, []);
});

test("ordinary differences between a page and its markup still identify the job", () => {
  const read = (html: string, at = url, asked: string | undefined = title) =>
    parseJobPostingJsonLd(html, [at], asked)?.title;
  const page = (link: string | undefined, name = title) => `<h1>QA Engineer</h1>${ld(posting(link, name))}`;
  assert.equal(read(page(undefined)), title);
  assert.equal(read(page("https://example.org")), title, "the employer's home page");
  assert.equal(read(page("https://example.org/jobs")), title, "the listing it belongs to");
  assert.equal(read(page(`${url}/apply`)), title, "its own apply link");
  assert.equal(read(page("https://example.org/en/jobs/qa-engineer")), title, "a language folder");
  assert.equal(read(page("https://example.org/jobs/884213")), title, "a numbered link for a named page");
  assert.equal(read(page(undefined, "QA Engineer (Remote)")), "QA Engineer (Remote)");
  assert.equal(
    read(`<h1>Join our team</h1>${ld(posting(undefined, "Test Engineer"))}`, url, "QA role"),
    "Test Engineer",
  );
});

test("a sign-in screen is recognised whatever job it names", () => {
  for (const html of [
    "<title>Sign in to apply for QA Engineer</title><h1>Sign in</h1>",
    "<title>QA Engineer | Sign in</title>",
    "<title>QA Engineer - Acme</title><h1>Log in to your account</h1>",
    "<title>Acme</title><h2>Sign in to apply for QA Engineer</h2>",
    "<title>QA Engineer</title><h1>Create an account</h1>",
  ]) {
    assert.equal(isGatePage(html, title), true, html);
  }
  for (const [html, asked] of [
    ["<title>QA Engineer - Acme</title><h1>QA Engineer</h1><h2>Log in</h2>", title],
    ["<title>QA Engineer - Acme</title><h2>Sign in</h2>", title],
    ["<title>Login Support Specialist</title><h1>Login Support Specialist</h1>", "Login Support Specialist"],
  ] as const) {
    assert.equal(isGatePage(html, asked), false, html);
  }
});

test("only text a reader can see confirms a job", async () => {
  const status = async (html: string) => {
    serve(html);
    return (await checkLiveness(url, title)).blocked ? "unconfirmed" : "confirmed";
  };
  for (const hidden of [
    "<title>Careers</title><script>window.search = 'QA Engineer'</script>",
    "<title>Careers</title><script>var html = '<h1>QA Engineer</h1>'</script>",
    "<title>Careers</title><!-- QA Engineer --><template><p>QA Engineer</p></template>",
    "<title>Careers</title><style>.x::after { content: 'QA Engineer' }</style>",
    "<title>Careers</title><script>window.search = 'QA Engineer'",
    "<title>Careers</title><p>QA Engineering at Acme</p>",
  ]) {
    assert.equal(await status(hidden), "unconfirmed", hidden);
  }
  for (const shown of [
    "<title>Careers</title><div><b>QA</b> Engineer</div>",
    '<title>QA Engineer - Acme</title><div id="root"></div>',
    '<meta property="og:title" content="QA Engineer"><div id="root"></div>',
  ]) {
    assert.equal(await status(shown), "confirmed", shown);
  }
});

test("a careers page date with no time stays a day and is never high confidence", () => {
  const read = (datePosted: string) => {
    const [job] = jobsFromCareerPage(ld(posting(url, title, { datePosted })), url);
    return [job?.posted_at, job?.freshness_confidence];
  };
  assert.deepEqual(read("2026-12-19"), ["2026-12-19", "medium"]);
  assert.deepEqual(read("2026-12-19T10:30:00Z"), ["2026-12-19T10:30:00.000Z", "high"]);
});

test("a day alone counts from the past 24 hours up, never in a shorter window", async () => {
  serve(`<h1>QA Engineer</h1>${ld(posting(url, title, { datePosted: "2026-12-19" }))}`);
  const { jobs } = await verifyJobs({ urls: [url], freshness_hours: 0 });
  const at = (clock: string) => Date.parse(`2026-12-19T${clock}Z`);
  for (const clock of ["00:15:00", "09:00:00", "23:45:00"]) {
    for (const w of ["1", "4", "8", "12"] as const) assert.equal(countInWindow(jobs, w, at(clock)), 0, `${w} ${clock}`);
    assert.equal(countInWindow(jobs, "24", at(clock)), 1, clock);
    assert.equal(pickWindow(jobs, at(clock)), "24");
  }
});

const listed = (id: number, name = title) => ({
  title: name,
  externalPath: `/job/Chicago/Engineer_JR${id}`,
  locationsText: "Chicago",
  postedOn: "Posted Today",
});
const workday = (token: string) => ({
  roles: [title],
  boards: [{ source: "workday" as const, token: `${token}.wd5/Careers` }],
  limit: 0,
  defer_salary: true,
});

test("an old Workday requisition cannot hide a fresh one with the same title", async () => {
  globalThis.fetch = async (input) => {
    const at = urlOf(input);
    if (!at.includes("/job/")) return Response.json({ total: 3, jobPostings: [listed(1), listed(2), listed(3)] });
    const age = at.endsWith("JR1") ? 5 : 0;
    const startDate = new Date(Date.now() - age * 86_400_000).toISOString().slice(0, 10);
    return Response.json({ jobPostingInfo: { startDate } });
  };
  const { jobs } = await expandBoards(workday("stale-hides"));
  assert.equal(jobs.length, 1);
  const links = [jobs[0]!.apply_url, ...(jobs[0]!.alternate_urls ?? [])].map((link) => link.split("_").at(-1));
  assert.deepEqual(links.sort(), ["JR2", "JR3"]);
});

for (const [name, second] of [
  ["empty", () => Response.json({ total: 0, jobPostings: [] })],
  ["short", () => Response.json({ total: 0, jobPostings: [listed(50, "Nurse")] })],
  ["unreadable", () => new Response("Unavailable")],
  ["refused", () => new Response("slow down", { status: 403 })],
] as const) {
  test(`a Workday board whose second page is ${name} keeps the first and says it is partial`, async () => {
    globalThis.fetch = async (input, init) => {
      if (urlOf(input).includes("/job/")) return Response.json({ jobPostingInfo: {} });
      if ((JSON.parse(init!.body as string) as { offset: number }).offset) return second();
      const jobPostings = Array.from({ length: 20 }, (_, i) => listed(i, i ? "Nurse" : title));
      return Response.json({ total: 60, jobPostings });
    };
    const { meta, jobs, warnings } = await expandBoards(workday(`second-${name}`));
    assert.equal(jobs.length, 1);
    assert.equal(meta.boards_partial?.length, 1);
    assert.ok(warnings.some((w) => /read only in part/.test(w)));
  });
}

test("a Workday board rate-limited on a later page keeps its first page and is read again by a sweep", async () => {
  globalThis.fetch = async (input, init) => {
    if (urlOf(input).includes("/job/")) return Response.json({ jobPostingInfo: {} });
    if ((JSON.parse(init!.body as string) as { offset: number }).offset) return new Response("", { status: 429 });
    const jobPostings = Array.from({ length: 20 }, (_, i) => listed(i, i ? "Nurse" : title));
    return Response.json({ total: 60, jobPostings });
  };
  const refused: string[] = [];
  const swept = await expandBoards({
    ...workday("limited-sweep"),
    onThrottled: (board) => refused.push(board.token),
  });
  assert.deepEqual([swept.jobs.length, refused], [1, ["limited-sweep.wd5/Careers"]]);
  assert.deepEqual(swept.meta.boards_throttled, { workday: 1 });
  const direct = await expandBoards(workday("limited-direct"));
  assert.deepEqual([direct.jobs.length, direct.meta.boards_partial?.length], [1, 1]);
});

test("slow Wellfound checks end at the search's own time limit and say what was not read", async () => {
  const budget = 600;
  globalThis.fetch = async (input, init) => {
    const at = urlOf(input);
    if (at.includes("/role/")) {
      return new Response(Array.from({ length: 12 }, (_, i) => `/jobs/${888_880 + i}-actuary`).join(" "));
    }
    await delay(80, undefined, { signal: init?.signal ?? undefined });
    return new Response(`<h1>Actuary</h1>${ld(posting(at, "Actuary"))}`);
  };
  const started = performance.now();
  const { jobs, warnings } = await findJobs(
    { roles: ["Actuary"], sources: ["wellfound"], use_catalog: false },
    { provider: { name: "offline", search: async () => [] }, totalBudgetMs: budget },
  );
  assert.ok(performance.now() - started < budget + 400);
  assert.ok(jobs.length > 0, "what was read in time is kept");
  assert.ok(warnings.some((w) => /not read before the time limit.*incomplete/.test(w)));
});

test("a Dayforce apply page is read from the record it was drawn from", async () => {
  const link = "https://jobs.dayforcehcm.com/en-US/acme/PORTAL/jobs/43269/apply";
  const job = { jobPostingId: 43269, jobTitle: "Demand Planner", postingStartTimestampUTC: "2026-12-18T05:00:00Z" };
  const page = (data: object) => {
    const queries = [{ state: { data: { items: [] } } }, { state: { data } }];
    const props = { props: { pageProps: { dehydratedState: { queries } } } };
    return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(props)}</script>`;
  };
  const read = async (data: object) => {
    serve(page(data));
    const { jobs } = await verifyJobs({ urls: [{ url: link, title: "Demand Planner" }], freshness_hours: 0 });
    return [jobs[0]?.posted_at, jobs[0]?.link_status];
  };
  assert.deepEqual(await read(job), ["2026-12-18", "confirmed"]);
  assert.deepEqual(await read({ ...job, jobPostingId: 1 }), [null, "unconfirmed"]);
});
