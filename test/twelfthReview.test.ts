import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { sameRequisition } from "../src/core/dedupe.js";
import { JobStream } from "../src/core/jobStream.js";
import { expandBoards, paylocityEmployer, teamtailorWorkplace } from "../src/core/expandBoards.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import type { SweepView } from "../src/core/sweepJobs.js";
import type { Job } from "../src/core/types.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { enrich } from "../src/enrich/index.js";
import { extractSalary } from "../src/enrich/salary.js";
import { workdayDetailUrl } from "../src/enrich/workday.js";
import { terminalGapNote } from "../src/mcp/registerTools.js";
import { renderReport } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user full sweep of 0.4.21: hybrid Teamtailor jobs as remote, pay lost to a bonus, verify_jobs damaging feed-read jobs, a cancelled sweep's coverage, Workday /details/ links and blocked pages, and the smaller issues after them. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  resetBoardCache();
  globalThis.fetch = realFetch;
});

const recent = () => new Date(Date.now() - 3_600_000).toUTCString();

// --- Teamtailor ---

test("Teamtailor's hybrid and onsite postings are not remote; fully is", async () => {
  assert.equal(teamtailorWorkplace("fully"), "remote");
  assert.equal(teamtailorWorkplace("hybrid"), "hybrid");
  assert.equal(teamtailorWorkplace("onsite"), "onsite");
  assert.equal(teamtailorWorkplace("none"), null);
  const item = (id: number, title: string, status: string) =>
    `<item><title>${title}</title><pubDate>${recent()}</pubDate><link>https://hadean.teamtailor.com/jobs/${id}-x</link><remoteStatus>${status}</remoteStatus><description>Build things.</description><tt:locations><tt:location><tt:city>London</tt:city><tt:country>United Kingdom</tt:country></tt:location></tt:locations></item>`;
  globalThis.fetch = (async () =>
    new Response(
      `<rss><channel>${item(1, "Product Manager A", "hybrid")}${item(2, "Product Manager B", "onsite")}${item(3, "Product Manager C", "fully")}${item(4, "Product Manager D", "none")}</channel></rss>`,
    )) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "teamtailor", token: "hadean" }],
    roles: ["Product Manager"],
    remote: true,
    freshness_hours: 48,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Product Manager C"],
  );
});

// --- pay ---

test("a pay range stays pay when a bonus is named after it, and a currency code before the dollar sign stays", () => {
  assert.equal(extractSalary("Base pay range $84,640 - $105,800 Target Bonus Percentage 12.5%"), "$84,640 - $105,800");
  assert.equal(extractSalary("$84,640 - $105,800 bonus eligible"), "$84,640 - $105,800");
  assert.equal(extractSalary("We pay a $5,000 signing bonus"), "");
  assert.equal(extractSalary("Perks: €60/month Lifestyle allowance"), "");
  assert.equal(
    extractSalary("Compensation Colombia - COP$12,000,000 - 22,250,000 per month"),
    "COP$12,000,000 - 22,250,000 per month",
  );
  assert.equal(extractSalary("Mexico - MX$70,000 - 140,000 per month"), "MX$70,000 - 140,000 per month");
  assert.equal(extractSalary("Salary: $120,000 - $140,000 per year"), "$120,000 - $140,000 per year");
});

// --- verify_jobs reads what expand_boards reads ---

test("verify_jobs reads a Personio posting from its board's feed: remote, dated and decoded", async () => {
  const created = new Date(Date.now() - 3_600_000).toISOString();
  const xml = `<workzag-jobs><position><id>2945907</id><office>Remote</office><name>Senior R&amp;D Engineer</name><createdAt>${created}</createdAt><jobDescriptions></jobDescriptions></position></workzag-jobs>`;
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/xml")
      ? new Response(xml)
      : new Response("<title>AI-native Software Factory</title>")) as typeof fetch;
  const result = await verifyJobs({ urls: ["https://zvoove.jobs.personio.de/job/2945907"], freshness_hours: 48 });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.company.toLowerCase(), j.remote, j.posted_at]),
    [["Senior R&D Engineer", "zvoove", true, created]],
    JSON.stringify(result.rejected),
  );
});

test("verify_jobs dates a BambooHR posting from its own detail record", async () => {
  const day = new Date().toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).endsWith("/careers/184/detail")
      ? Response.json({
          result: {
            jobOpening: {
              jobOpeningName: "Marketing Operations Specialist (Remote)",
              datePosted: day,
              atsLocation: { city: "Bogota", country: "Colombia" },
            },
          },
        })
      : new Response("<title>Careers</title>")) as typeof fetch;
  const job = await enrich({ url: "https://generation.bamboohr.com/careers/184", title: "", snippet: "" } as Parameters<
    typeof enrich
  >[0]);
  assert.equal(job.posted_at, day);
  assert.equal(job.location, "Bogota, Colombia");
  assert.equal(job.remote, true);
});

test("Trakstar boilerplate saying 'anytime, anywhere' does not make an on-site intern remote", async () => {
  const item = `<item><title>Software Engineer Intern</title><link>https://planate.hire.trakstar.com/jobs/fk0z8vs</link><pubDate>${recent()}</pubDate><description>Solutions anytime, anywhere. Work on-site daily in our office.</description><city>Manila</city><country>Philippines</country></item>`;
  globalThis.fetch = (async () => new Response(`<rss><channel>${item}</channel></rss>`)) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "trakstar", token: "planate" }],
    roles: ["Software Engineer Intern"],
    freshness_hours: 48,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.remote),
    [false],
  );
});

// --- a cancelled sweep ---

test("a cancelled sweep names the boards refused and never read, and that pay was not checked", () => {
  const view = {
    status: "cancelled",
    meta: {
      boards_read: 198_360,
      slice_total: 198_360,
      found: 1244,
      legs: [],
      throttled: { ashby: 10_000, lever: 500 },
    },
  } as unknown as SweepView;
  const note = terminalGapNote(view) ?? "";
  assert.match(note, /tried 198360 of 198360 boards, and 10500 of those were refused with HTTP 429/);
  assert.match(note, /postings on 10500 board\(s\) are missing/);
  assert.match(note, /Pay is checked at the end of a sweep/);
});

function boards(n: number): CatalogRow[] {
  return Array.from({ length: n }, (_, i) => ({
    source: "ashby",
    token: `board-${i}`,
    name: `Board ${i}`,
    industry: "computer software",
    country: "united states",
  }));
}

test("a sweep's progress carries the boards still refused, and its retries stop at their time limit", async () => {
  const clock = { now: 0 };
  const seen: Array<Record<string, number> | undefined> = [];
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    clock.now += 10;
    return { jobs: [] as Job[], warnings: [], throttled: { ashby: refs.length }, throttled_boards: refs };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(120), {
    expand,
    now: () => clock.now,
    // Each pause runs past the twenty minutes the retries may take in all.
    sleep: async () => {
      clock.now += 21 * 60_000;
    },
    onProgress: (progress) => seen.push(progress.throttled),
    knownForFamily: () => new Set<string>(),
  });
  assert.deepEqual(seen.at(-1), { ashby: 120 });
  assert.match(
    result.warnings.join(" "),
    /Stopped retrying rate-limited boards after 20 minutes, with 120 not read again/,
  );
  assert.deepEqual(result.meta.throttled, { ashby: 120 });
});

// --- Workday ---

test("a Workday /details/ link is read from the JSON its /job/ link serves", () => {
  assert.equal(
    workdayDetailUrl("https://etsy.wd5.myworkdayjobs.com/en-US/Etsy_Careers/details/Senior-Product-Manager_JR6155-1"),
    "https://etsy.wd5.myworkdayjobs.com/wday/cxs/etsy/Etsy_Careers/job/Senior-Product-Manager_JR6155-1",
  );
});

test("a Workday posting whose page is refused is reported, not silently left out of a remote search", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (urlOf(input).endsWith("/jobs")) {
      return Response.json({
        total: 1,
        jobPostings: [
          { title: "Product Manager", externalPath: "/job/Brooklyn/Product-Manager_R9", postedOn: "Posted Today" },
        ],
      });
    }
    return new Response("", { status: 403 });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "etsy.wd5/Etsy_Careers" }],
    roles: ["Product Manager"],
    remote: true,
    freshness_hours: 48,
  });
  assert.deepEqual(result.jobs, []);
  const warning = result.warnings.find((w) => /whose own page could not be read/.test(w)) ?? "";
  assert.match(warning, /Left out 1 Workday posting/);
  assert.match(warning, /Product-Manager_R9/);
  assert.ok(!result.warnings.some((w) => /detail enrichment clarified/.test(w)));
});

// --- names, duplicates and the report ---

test("a Paylocity employer drops the page's 'Career Page' label", () => {
  assert.equal(
    paylocityEmployer("<title>Acumen &amp; DCI Career Page - Job Opportunities</title>", "Job Opportunities"),
    "Acumen & DCI",
  );
  assert.equal(
    paylocityEmployer("<title>Whisker - Senior Software Engineer</title>", "Senior Software Engineer"),
    "Whisker",
  );
});

test("Workable's index page and the employer's page of one posting are one row", () => {
  const base = {
    title: "Product Manager",
    company: "Clinigen",
    location: "United Kingdom",
    remote: true,
    freshness_confidence: "high" as const,
    snippet: "",
    source: "workable",
    salary: null,
  };
  const index = {
    ...base,
    id: "a",
    posted_at: "2026-12-17T11:54:52.226Z",
    apply_url:
      "https://jobs.workable.com/view/sEfLaQ6SvnVCdeK8udbvHZ/remote-product-manager-in-united-kingdom-at-clinigen",
  };
  const employer = { ...base, id: "b", posted_at: "2026-12-17", apply_url: "https://apply.workable.com/j/62B044F6E6" };
  assert.equal(sameRequisition(index, employer), true);
  const stream = new JobStream();
  stream.add(index);
  stream.add(employer);
  assert.equal(stream.jobs.length, 1);
  // A different day is a different posting, even under one label.
  assert.equal(sameRequisition(index, { ...employer, posted_at: "2026-11-02" }), false);
});

test("the report says pay was not found rather than not stated, and labels All as the dated jobs", () => {
  const now = new Date().toISOString();
  const job = (id: string, posted: string | null): Job => ({
    id,
    title: "Software Engineer",
    company: id,
    location: "Remote",
    remote: true,
    posted_at: posted,
    freshness_confidence: posted ? "high" : "low",
    apply_url: `https://example.com/${id}`,
    snippet: "",
    source: "greenhouse",
    salary: null,
  });
  const html = renderReport({ title: "Check", jobs: [job("a", now), job("b", null)] });
  assert.match(html, /no salary found/);
  assert.doesNotMatch(html, /salary not stated/);
  assert.match(html, />All dated \(1\)</);
});

// --- a full sweep searches the indexes further ---

test("a raised request cap lets the platform-index search reach every widened title", async () => {
  const asked = new Set<string>();
  const roles = Array.from({ length: 24 }, (_, i) => `Title ${i}`);
  const result = await vendorSearch(
    { roles, widen_roles: false, max_queries: 160 },
    {
      record: () => {},
      fetch: async (url) => {
        asked.add(new URL(url).searchParams.get("keyword") ?? new URL(url).searchParams.get("query") ?? "");
        return { content: [], jobs: [] };
      },
    },
  );
  assert.equal(asked.size, 24);
  assert.ok(!result.warnings.some((w) => /title\(s\) unsearched/.test(w)));
});

test("verify_jobs dates a Paylocity posting from its board's listing, which its page leaves out", async () => {
  const id = "236047d3-9ad6-4aa6-abf8-174bba32fef8";
  const published = new Date(Date.now() - 3_600_000).toISOString();
  const listing = `<title>Acumen &amp; DCI Career Page - Job Opportunities</title><script>window.pageData = {"Jobs":[{"JobId":4680513,"JobTitle":"Senior Software Quality Engineer","PublishedDate":"${published}","IsRemote":true,"IndeedRemoteType":2,"JobLocation":{"City":"","State":"","Country":"USA"}}],"x":1}</script>`;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/jobs/All/")) return new Response(url.includes(id) ? listing : "<title>Paylocity</title>");
    return new Response(
      `<title>Acumen &amp; DCI Career Page - Senior Software Quality Engineer</title><a href="/x/${id}">jobs</a>`,
    );
  }) as typeof fetch;
  const result = await verifyJobs({
    urls: ["https://recruiting.paylocity.com/recruiting/jobs/Details/4680513"],
    freshness_hours: 48,
  });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.company, j.remote, j.posted_at]),
    [["Senior Software Quality Engineer", "Acumen & DCI", true, published]],
    JSON.stringify(result.rejected),
  );
});
