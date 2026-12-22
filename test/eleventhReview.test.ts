import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { boardFromUrl, expandBoards, workdayAgeFloor } from "../src/core/expandBoards.js";
import { cleanTitle } from "../src/core/normalize.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { isBoardPage, verifyJobs } from "../src/core/verifyJobs.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { withoutOtherJobs } from "../src/enrich/page.js";
import { employerName } from "../src/enrich/workday.js";
import { extractSalary } from "../src/enrich/salary.js";
import { renderReport } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user review of 0.4.20: another company's pay from a Similar Jobs list, Workday's "30+ Days Ago" in a week's search, perks read as pay, find_jobs reaching one or two titles, board pages and Workday /details/ links misread, messy names, and checkboxes that looked ticked. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  resetBoardCache();
  globalThis.fetch = realFetch;
});

// --- another company's pay ---

test("pay listed under a Similar Jobs heading belongs to those jobs, not this one", async () => {
  const ld = {
    "@type": "JobPosting",
    title: "Software Engineer",
    datePosted: new Date().toISOString(),
    hiringOrganization: { name: "Prachub" },
    description: "Build the product with us.",
  };
  const html =
    `<script type="application/ld+json">${JSON.stringify(ld)}</script><h1>Software Engineer</h1><p>Build the product with us.</p>` +
    `<div><h2 class="text-2xl">Similar Jobs</h2><a>Cyberhaven</a><div>Staff Software Engineer</div><div>$220k – $260k</div></div>`;
  globalThis.fetch = (async () => new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;
  const result = await verifyJobs({
    urls: ["https://wellfound.com/jobs/5356884-software-engineer"],
    freshness_hours: 168,
  });
  assert.equal(result.jobs.length, 1, JSON.stringify(result.rejected));
  assert.ok(!result.jobs[0]!.salary, `salary was ${result.jobs[0]!.salary}`);
  assert.equal(withoutOtherJobs("<p>$100k</p><h3>Related roles</h3><p>$200k</p>"), "<p>$100k</p>");
  assert.equal(withoutOtherJobs("<p>Pay $100k</p>"), "<p>Pay $100k</p>");
});

// --- Workday's "30+ Days Ago" ---

test("a Workday posting 30+ days old is left out of a week's board read", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    if (url.endsWith("/jobs")) {
      return Response.json({
        total: 2,
        jobPostings: [
          {
            title: "Software Engineer Old",
            externalPath: "/job/Remote/Software-Engineer-Old_R1",
            postedOn: "Posted 30+ Days Ago",
          },
          {
            title: "Software Engineer New",
            externalPath: "/job/Remote/Software-Engineer-New_R2",
            postedOn: "Posted Today",
          },
        ],
      });
    }
    return Response.json({
      jobPostingInfo: { title: "Software Engineer New", startDate: new Date().toISOString().slice(0, 10) },
    });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "firstam.wd1/firstamericancareers" }],
    roles: ["Software Engineer"],
    freshness_hours: 168,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Software Engineer New"],
  );
  assert.ok(!asked.some((url) => url.includes("Software-Engineer-Old")), "the old posting's page was not read");
  assert.ok(!result.warnings.some((w) => /Software Engineer Old/.test(w)));
});

test("Workday's 30+ bucket is a floor; exact ages are not", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(workdayAgeFloor("Posted 30+ Days Ago", now), "2026-11-21T12:00:00.000Z");
  assert.equal(workdayAgeFloor("Posted 3 Days Ago", now), null);
  assert.equal(workdayAgeFloor(undefined, now), null);
});

// --- perks are not pay ---

test("a perk named between the amount and its benefit word is not pay", () => {
  assert.equal(extractSalary("Perks: €60/month Lifestyle allowance and a laptop"), "");
  assert.equal(extractSalary("We offer a $90/month internet subsidy"), "");
  assert.equal(extractSalary("$50/month gym membership"), "");
  assert.equal(extractSalary("$130,000 - $150,000 base plus bonus"), "$130,000 - $150,000");
  assert.equal(extractSalary("$140,000 - $160,000 and equity"), "$140,000 - $160,000");
  assert.equal(extractSalary("$150,000 - $180,000 per year plus annual bonus"), "$150,000 - $180,000 per year");
  assert.equal(extractSalary("Pay: $60/hour"), "$60/hour");
});

// --- find_jobs reaches every title asked for ---

test("the platform-index search reaches every title asked for before any title's later pages", async () => {
  let clock = 1_000_000;
  const asked: string[] = [];
  const result = await vendorSearch(
    { roles: ["Software Engineer", "Product Manager", "Marketing Analyst"], widen_roles: false, budget_ms: 8_000 },
    {
      now: () => clock,
      record: () => {},
      fetch: async (url) => {
        asked.push(url);
        clock += 1_000;
        const term = new URL(url).searchParams.get("keyword") ?? new URL(url).searchParams.get("query") ?? "";
        const job = { title: term, created: new Date(clock).toISOString(), company: { title: "Acme" } };
        return url.includes("smartrecruiters")
          ? {
              content: Array.from({ length: 100 }, (_, i) => ({
                id: `${term}-${i}`,
                name: term,
                releasedDate: new Date(clock).toISOString(),
                company: { identifier: "acme", name: "Acme" },
              })),
            }
          : {
              jobs: [{ ...job, url: `https://jobs.workable.com/view/${encodeURIComponent(term)}` }],
              nextPageToken: "more",
            };
      },
    },
  );
  for (const role of ["Software%20Engineer", "Product%20Manager", "Marketing%20Analyst"])
    assert.ok(
      asked.some((url) => url.includes(role)),
      `${role} was never asked: ${asked.join("\n")}`,
    );
  assert.ok(result.meta.queries <= 8);
});

// --- board pages and posting links ---

test("board front pages on every platform are told apart from postings, Workday /details/ links included", () => {
  const boards = [
    "https://jobs.jobvite.com/spok/jobs",
    "https://ats.rippling.com/moderncampus/jobs",
    "https://tixtrack.teamtailor.com/jobs",
    "https://tixtrack.teamtailor.com/",
    "https://axiomcloud.applytojob.com/apply",
    "https://axiomcloud.applytojob.com/",
    "https://boards.greenhouse.io/embed/job_board?for=samsara",
    "https://matrix42.jobs.personio.de/",
    "https://careers.smartrecruiters.com/Mirantis",
    "https://jobs.smartrecruiters.com/Mirantis",
    "https://hirasmus.pinpointhq.com/en",
    "https://vetsez.breezy.hr/",
  ];
  const postings = [
    "https://etsy.wd5.myworkdayjobs.com/en-US/Etsy_Careers/details/Senior-Product-Manager--Audience-and-Signals--Martech-_JR6155-1",
    "https://salesforce.wd12.myworkdayjobs.com/en-US/External_Career_Site/details/Field-Marketing-Analyst_JR369995",
    "https://axiomcloud.applytojob.com/apply/4KchornRQq/Software-Engineer-Fully-Remote",
    "https://ats.rippling.com/delos-careers/jobs/fb7b626c-a0fa-438a-9a43-d986eb03d5d7",
    "https://tixtrack.teamtailor.com/jobs/123456-software-engineer",
    "https://matrix42.jobs.personio.de/job/1234567",
    "https://jobs.smartrecruiters.com/Mirantis/744000098765432",
    "https://boards.greenhouse.io/embed/job_app?for=toast&token=8439956",
    "https://vetsez.breezy.hr/p/abc123-engineer",
    "https://jobs.ashbyhq.com/rula/22a909c8-432d-4c40-b8fd-39defae52936",
  ];
  for (const url of boards) assert.equal(isBoardPage(url), true, url);
  for (const url of postings) assert.equal(isBoardPage(url), false, url);
  assert.deepEqual(boardFromUrl("https://boards.greenhouse.io/embed/job_board?for=samsara"), {
    source: "greenhouse",
    token: "samsara",
  });
  assert.deepEqual(boardFromUrl("https://careers.smartrecruiters.com/Mirantis"), {
    source: "smartrecruiters",
    token: "Mirantis",
  });
});

// --- clean names ---

test("a Workday employer's tax id and a page's section name are left out of names", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      jobPostingInfo: {
        title: "Senior Software Engineer (Remote)",
        startDate: new Date().toISOString().slice(0, 10),
        location: "Remote",
      },
      hiringOrganization: { name: "95-2563019 First American Trust, F.S.B." },
    })) as typeof fetch;
  const result = await verifyJobs({
    urls: [
      "https://firstam.wd1.myworkdayjobs.com/en-US/firstamericancareers/job/Senior-Software-Engineer--CA---Remote-_R059294",
    ],
    freshness_hours: 168,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.company),
    ["First American Trust, F.S.B."],
    JSON.stringify(result.rejected),
  );
  assert.equal(
    cleanTitle("Senior Product Manager, AI Sales Platform | Open Positions"),
    "Senior Product Manager, AI Sales Platform",
  );
  assert.equal(cleanTitle("Head of Open Positions Strategy"), "Head of Open Positions Strategy");
});

// --- the report's checkboxes ---

test("an unticked Mark reviewed box is not filled like a ticked one", () => {
  const html = renderReport({ title: "Check", jobs: [] });
  assert.match(html, /li\.job input\[type=checkbox\] \{ background-color: var\(--resultsbg\)/);
  assert.match(html, /li\.job input\[type=checkbox\]:checked \{ background-color: var\(--text\)/);
});

test("an entity number comes off a Workday employer only when the rest names the tenant", () => {
  assert.equal(
    employerName("110 salesforce.com Canada Corporation", "salesforce"),
    "salesforce.com Canada Corporation",
  );
  assert.equal(employerName("95-2563019 First American Trust, F.S.B.", "firstam"), "First American Trust, F.S.B.");
  assert.equal(employerName("100 Thieves LLC", "100thieves"), "100 Thieves LLC");
  assert.equal(employerName("", "crowdstrike"), "crowdstrike");
});
