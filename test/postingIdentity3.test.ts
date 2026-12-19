import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { verifyJobs } from "../src/core/verifyJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { sameRequisition } from "../src/core/dedupe.js";
import { compareIdentity, postingIdentity } from "../src/core/normalize.js";
import { sourceForUrl } from "../src/core/sources.js";
import { JobStream } from "../src/core/jobStream.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { urlOf } from "./helpers/urlOf.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review b88e0a0 findings 1, 2 and 6: ids read the way each reader writes its links, redirects judged on issuer, tenant and id, and closure notices tied to their own listing. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();
const STALE = new Date(Date.now() - 90 * 3_600_000).toISOString();
const BOARD = "01010101-aaaa-4aaa-aaaa-010101010101";
const ONE = "11010101-bbbb-4bbb-bbbb-010101010101";
const TWO = "21010101-bbbb-4bbb-bbbb-010101010101";
const ukg = (id: string, page = "OpportunityDetail") =>
  `https://recruiting2.ultipro.com/acme/JobBoard/${BOARD}/${page}?opportunityId=${id}`;
const adp = (cid: string, id: string) =>
  `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&jobId=${id}`;

const job = (url: string, extra: Partial<Job> = {}): Job => ({
  id: url,
  company: "Acme",
  title: "QA Engineer",
  source: sourceForUrl(url),
  location: "Austin",
  remote: false,
  apply_url: url,
  posted_at: NOW,
  freshness_confidence: "high",
  salary: null,
  snippet: "QA",
  ...extra,
});

const posting = (datePosted: string) =>
  `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: "QA Engineer",
    hiringOrganization: { name: "Acme" },
    datePosted,
  })}</script><h1>QA Engineer</h1>`;

const different: Array<[string, string, string]> = [
  ["UltiPro opportunities on one board", ukg(ONE), ukg(TWO)],
  [
    "Dayforce tenants whose names look like locales",
    "https://jobs.dayforcehcm.com/en-US/ab/CANDIDATEPORTAL/jobs/43210",
    "https://jobs.dayforcehcm.com/en-US/cd/CANDIDATEPORTAL/jobs/43210",
  ],
  ["ADP customers sharing a job number", adp(ONE, "456789"), adp(TWO, "456789")],
  [
    "Workday references with an underscore inside",
    "https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Austin/QA-Engineer_R26_1409",
    "https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Austin/QA-Engineer_R27_1409",
  ],
  [
    "Breezy postings whose titles share a year",
    "https://acme.breezy.hr/p/2ba45fb440c2-qa-engineer-2027",
    "https://acme.breezy.hr/p/3ba45fb440c2-qa-engineer-2027",
  ],
];

for (const [name, stale, fresh] of different) {
  test(`${name} stay two postings and keep their own pay`, () => {
    assert.equal(sameRequisition(job(stale), job(fresh)), false);
    const stream = new JobStream();
    stream.add(job(stale));
    stream.add(job(fresh));
    stream.revise(job(fresh, { salary: "$140k" }));
    const pay = new Map(stream.jobs.map((j) => [j.apply_url, j.salary]));
    assert.equal(pay.get(stale), null);
    assert.equal(pay.get(fresh), "$140k");
  });

  // ADP is verified through its own endpoint, which needs a different fixture.
  if (name.startsWith("ADP")) continue;
  for (const staleFirst of [true, false]) {
    test(`${name}: verify_jobs keeps the fresh one, stale ${staleFirst ? "first" : "second"}`, async () => {
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        new Response(posting(urlOf(input) === stale ? STALE : NOW))) as typeof fetch;
      const result = await verifyJobs({ urls: staleFirst ? [stale, fresh] : [fresh, stale], freshness_hours: 24 });
      assert.deepEqual(
        result.jobs.map((j) => j.apply_url),
        [fresh],
      );
    });
  }
}

test("links to one posting under another page, locale or site are still the same posting", () => {
  const same: Array<[string, string]> = [
    [ukg(ONE), ukg(ONE.toUpperCase(), "OpportunityApply")],
    [
      "https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/43210",
      "https://jobs.dayforcehcm.com/acme/CANDIDATEPORTAL/jobs/43210/apply",
    ],
    [
      "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_JR-1",
      "https://acme.wd1.myworkdayjobs.com/External/job/Remote/Senior-QA_JR-1/apply",
    ],
    ["https://careers.example.com/en/jobs/43210", "https://careers.example.com/jobs/43210"],
  ];
  for (const [a, b] of same) assert.deepEqual(compareIdentity(a, b), { same: true }, `${a} and ${b}`);
});

test("a board page names no posting", () => {
  assert.equal(postingIdentity(`https://recruiting2.ultipro.com/acme/JobBoard/${BOARD}`), null);
  assert.equal(postingIdentity(`https://jobs.example.com/board/${BOARD}/Openings`), null);
});

test("an UltiPro board keeps two openings that share a title and place", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      opportunities: [ONE, TWO].map((Id) => ({
        Id,
        Title: "QA Engineer",
        PostedDate: NOW,
        Locations: [{ LocalizedDescription: "Austin" }],
      })),
    })) as typeof fetch;
  const result = await expandBoards({
    urls: [`https://recruiting2.ultipro.com/acme/JobBoard/${BOARD}`],
    freshness_hours: 24,
    group_requisitions: false,
    defer_salary: true,
  });
  assert.deepEqual(result.jobs.map((j) => j.apply_url).sort(), [ukg(ONE), ukg(TWO)]);
});

function landing(from: string, to: string, body: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(body), "url", { value: url });
  }) as typeof fetch;
}

const switched: Array<[string, string, string]> = [
  [
    "another Dayforce tenant with the same number",
    "https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/43210",
    "https://jobs.dayforcehcm.com/en-US/other/CANDIDATEPORTAL/jobs/43210",
  ],
  ["another UltiPro opportunity", ukg(ONE), ukg(TWO)],
  [
    "another Workday requisition in another city",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_JR-1234",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/QA-Engineer_JR-4321",
  ],
  ["another ADP customer with the same number", adp(ONE, "456789"), adp(TWO, "456789")],
];
for (const [name, from, to] of switched) {
  test(`a redirect to ${name} is a different posting`, async () => {
    landing(from, to, posting(NOW));
    const verdict = await checkLiveness(from, "QA Engineer");
    assert.equal(verdict.live, false, JSON.stringify(verdict));
  });
}

const kept: Array<[string, string, string]> = [
  [
    "a gh_jid link rewritten to a short path",
    "https://careers.example.org/openings?gh_jid=1111111",
    "https://careers.example.org/1111111",
  ],
  [
    "a Greenhouse board link sent to the employer's page",
    "https://boards.greenhouse.io/acme/jobs/1111111",
    "https://acme.example/careers?gh_jid=1111111",
  ],
  [
    "a Workday posting whose city changed",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_JR-1234",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/QA-Engineer_JR-1234",
  ],
];
for (const [name, from, to] of kept) {
  test(`${name} stays live`, async () => {
    landing(from, to, posting(NOW));
    const verdict = await checkLiveness(from, "QA Engineer");
    assert.deepEqual([verdict.live, verdict.blocked], [true, undefined], JSON.stringify(verdict));
  });
}

test("a redirect to an expired page is closed even when its URL keeps the id", async () => {
  const from = "https://careers.example.org/jobs/1111111";
  landing(from, "https://careers.example.org/jobs/1111111/expired", "<h1>QA Engineer</h1>");
  assert.equal((await checkLiveness(from, "QA Engineer")).live, false);
});

const FILLED = "This position has been filled.";
const lists: Array<[string, string, "closed" | "unconfirmed"]> = [
  [
    "the next list item is closed",
    `<ul><li><a>QA Engineer</a> Apply now</li><li><a>Data Analyst</a> ${FILLED}</li></ul>`,
    "unconfirmed",
  ],
  [
    "the next card is closed",
    `<div><a>QA Engineer</a> <a>Apply now</a></div><div><a>Data Analyst</a> ${FILLED}</div>`,
    "unconfirmed",
  ],
  [
    "the next unlinked item is closed",
    `<ul><li>QA Engineer Apply now</li><li>Data Analyst ${FILLED}</li></ul>`,
    "unconfirmed",
  ],
  [
    "the previous item is closed",
    `<ul><li><a>Data Analyst</a> ${FILLED}</li><li><a>QA Engineer</a> Apply now</li></ul>`,
    "unconfirmed",
  ],
  [
    "a longer title that contains this one is closed",
    `<ul><li><a>QA Engineer</a> Apply now</li><li><a>Senior QA Engineer</a> ${FILLED}</li></ul>`,
    "unconfirmed",
  ],
  [
    "its own item is closed after another notice far above",
    `<ul><li><a>Nurse</a> This job has expired. ${"details ".repeat(60)}</li><li><a>QA Engineer</a> ${FILLED}</li></ul>`,
    "closed",
  ],
  ["its own unlinked item is closed", `<ul><li>Nurse</li><li>QA Engineer - Austin ${FILLED}</li></ul>`, "closed"],
  ["a single posting says so", `<h1>QA Engineer</h1><div>This position has been <b>filled</b>.</div>`, "closed"],
  ["a single posting says so above its title", `<p>Sorry, ${FILLED}</p><h1>QA Engineer</h1>`, "closed"],
];
for (const [name, body, expected] of lists) {
  test(`after a redirect that drops the id: ${name} → ${expected}`, async () => {
    const from = "https://acme.example/careers/all?gh_jid=5555555";
    landing(from, "https://acme.example/careers/all", body);
    const verdict = await checkLiveness(from, "QA Engineer");
    assert.equal(verdict.live ? (verdict.blocked ? "unconfirmed" : "confirmed") : "closed", expected, verdict.reason);
  });
}
