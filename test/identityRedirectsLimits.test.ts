import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { findJobs } from "../src/core/findJobs.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { sameRequisition } from "../src/core/dedupe.js";
import { sourceForUrl } from "../src/core/sources.js";
import { JobStream } from "../src/core/jobStream.js";
import { urlOf } from "./helpers/urlOf.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review dd277d0 findings 1 to 3: provider-scoped identity, path-id redirects and result limits that do not stop checking early. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();
const STALE = new Date(Date.now() - 90 * 3_600_000).toISOString();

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

// Finding 1: identity is scoped by provider and tenant, and explicit conflicts survive the mirror shortcut.

const pairs: Array<[string, [string, string]]> = [
  [
    "Workday requisitions sharing a year",
    [
      "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_2026-101",
      "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_2026-202",
    ],
  ],
  [
    "Dayforce and JOIN postings sharing a number",
    [
      "https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/554433",
      "https://join.com/companies/acme/554433-qa-engineer",
    ],
  ],
  [
    "employer pages with different gh_jid values",
    ["https://careers.example.org/roles?gh_jid=1111111", "https://careers.example.org/roles?gh_jid=2222222"],
  ],
];

for (const [name, [stale, fresh]] of pairs) {
  test(`${name} stay two postings`, () => {
    assert.equal(sameRequisition(job(stale), job(fresh)), false);
  });

  test(`${name} never share a pay revision`, () => {
    const stream = new JobStream();
    stream.add(job(stale));
    stream.add(job(fresh));
    stream.revise(job(fresh, { salary: "$140k" }));
    const pay = new Map(stream.jobs.map((j) => [j.apply_url, j.salary]));
    assert.equal(stream.jobs.length, 2);
    assert.equal(pay.get(stale), null);
    assert.equal(pay.get(fresh), "$140k");
  });

  for (const staleFirst of [true, false]) {
    test(`${name}: verify_jobs keeps the fresh one when the stale one comes ${staleFirst ? "first" : "second"}`, async () => {
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        new Response(posting(urlOf(input) === stale ? STALE : NOW))) as typeof fetch;
      const result = await verifyJobs({ urls: staleFirst ? [stale, fresh] : [fresh, stale], freshness_hours: 24 });
      assert.deepEqual(
        result.jobs.map((j) => j.apply_url),
        [fresh],
      );
      assert.deepEqual(
        result.rejected.map((r) => r.url),
        [stale],
      );
    });
  }
}

test("a Greenhouse board link and the employer page carrying its gh_jid stay one posting", () => {
  const board = job("https://job-boards.greenhouse.io/acme/jobs/4321");
  const embed = job("https://acme.example/careers?gh_jid=4321");
  assert.equal(sameRequisition(board, embed), true);
});

// Finding 2: a redirect is judged by the ids on both sides, path ids included.

function redirect(from: string, to: string, body: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from && from !== to) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(body), "url", { value: url });
  }) as typeof fetch;
}

test("a redirect from one path id to another is not the posting asked about", async () => {
  const from = "https://job-boards.greenhouse.io/acme/jobs/7777777";
  redirect(from, "https://job-boards.greenhouse.io/acme/jobs/8888888", posting(NOW));
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, false, JSON.stringify(verdict));
});

test("a canonical rewrite that keeps the path id stays live", async () => {
  const from = "https://job-boards.greenhouse.io/acme/jobs/7777777";
  redirect(from, "https://job-boards.greenhouse.io/acme/jobs/7777777?gh_src=feed", posting(NOW));
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, undefined);
});

test("a redirect that drops a path id to a page showing only the title is unconfirmed", async () => {
  const from = "https://jobs.example-ats.test/acme/postings/7777777";
  redirect(from, "https://jobs.example-ats.test/acme/openings/all", "<h1>Open roles</h1><a>QA Engineer</a>");
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, true);
});

test("a page that says the posting is closed is still dead", async () => {
  const from = "https://job-boards.greenhouse.io/acme/jobs/7777777";
  redirect(from, from, "<h1>QA Engineer</h1><p>This job is no longer accepting applications.</p>");
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, false);
});

// Finding 3: a small limit keeps checking until it has a live posting or runs out of candidates.

test("find_jobs with limit 1 keeps checking past dead links to the live one", async () => {
  const token = "limit-one";
  const gh = (id: number) => `https://job-boards.greenhouse.io/${token}/jobs/${id}`;
  const checked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io")) {
      if (/\/jobs\/\d+/.test(url)) return Response.json({ content: "QA" });
      return Response.json({
        jobs: [111, 222, 333].map((id) => ({
          id,
          title: "QA Engineer",
          company_name: "Acme",
          absolute_url: gh(id),
          location: { name: "Austin" },
          first_published: NOW,
        })),
      });
    }
    checked.push(url);
    return new Response("<h1>QA Engineer</h1>Apply", { status: url.endsWith("333") ? 200 : 404 });
  }) as typeof fetch;
  const catalog: CatalogRow[] = [{ source: "greenhouse", token, name: "Acme", country: "", industry: "" }];
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["greenhouse"], freshness_hours: 24, limit: 1 },
    {
      provider: { name: "fixture", search: async () => [] },
      sweep: (input) => catalogSweep({ ...input, max_age_ms: 0 }, catalog),
    },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.apply_url),
    [gh(333)],
  );
  assert.equal(checked.length, 3);
});
