import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { verifyJobs } from "../src/core/verifyJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { sameRequisition } from "../src/core/dedupe.js";
import { postingIdOf } from "../src/core/normalize.js";
import { sourceForUrl } from "../src/core/sources.js";
import { JobStream } from "../src/core/jobStream.js";
import { urlOf } from "./helpers/urlOf.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review 77e009a findings 1 and 2: whole Workday references, tenant-scoped ids, no cross-issuer merge without evidence, JOIN's numeric id, and closure before title-only doubt. */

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

const pairs: Array<[string, [string, string]]> = [
  [
    "Workday references differing only before the number",
    [
      "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_JR-0042",
      "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_REQ-0042",
    ],
  ],
  [
    "Dayforce postings at two tenants sharing a number",
    [
      "https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/43210",
      "https://jobs.dayforcehcm.com/en-US/acme2/CANDIDATEPORTAL/jobs/43210",
    ],
  ],
  [
    "an employer path id and a different embedded gh_jid",
    ["https://acme.example/careers/1111111", "https://acme.example/careers?gh_jid=2222222"],
  ],
];

for (const [name, [stale, fresh]] of pairs) {
  test(`${name} stay two postings`, () => {
    assert.equal(sameRequisition(job(stale), job(fresh)), false);
  });

  test(`${name} keep their own pay`, () => {
    const stream = new JobStream();
    stream.add(job(stale));
    stream.add(job(fresh));
    stream.revise(job(fresh, { salary: "$140k" }));
    const pay = new Map(stream.jobs.map((j) => [j.apply_url, j.salary]));
    assert.equal(pay.get(stale), null);
    assert.equal(pay.get(fresh), "$140k");
  });

  for (const staleFirst of [true, false]) {
    test(`${name}: verify_jobs returns the fresh one and rejects the stale one, stale ${staleFirst ? "first" : "second"}`, async () => {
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

test("a Greenhouse board link and its gh_jid employer page are still one posting", () => {
  assert.equal(
    sameRequisition(
      job("https://job-boards.greenhouse.io/acme/jobs/4321"),
      job("https://acme.example/careers?gh_jid=4321"),
    ),
    true,
  );
});

test("a Workday redirect between two references is a different posting", async () => {
  const from = "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_JR-0042";
  const to = "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Austin/QA-Engineer_REQ-0042";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(posting(NOW)), "url", { value: url });
  }) as typeof fetch;
  assert.equal((await checkLiveness(from, "QA Engineer")).live, false);
});

test("JOIN's posting id is the numeric prefix of its slug", () => {
  assert.equal(postingIdOf("https://join.com/companies/acme/8123456-qa-engineer"), "8123456");
  assert.equal(postingIdOf("https://join.com/companies/acme/8123456-qa-engineer-2"), "8123456");
});

test("a JOIN redirect to the same posting under a new slug stays live", async () => {
  const from = "https://join.com/companies/acme/8123456-qa-engineer";
  const to = "https://join.com/companies/acme/8123456-qa-engineer-2";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(posting(NOW)), "url", { value: url });
  }) as typeof fetch;
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, true, JSON.stringify(verdict));
  assert.equal(verdict.blocked, undefined);
});

function landing(from: string, to: string, body: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(body), "url", { value: url });
  }) as typeof fetch;
}

test("a redirect that drops the id to a page saying the posting is filled is closed", async () => {
  const from = "https://acme.example/careers?gh_jid=5555555";
  landing(from, "https://acme.example/careers", "<h1>QA Engineer</h1><p>This position has been filled.</p>");
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, false, JSON.stringify(verdict));
});

test("a list page whose closure notice belongs to another listing stays unconfirmed", async () => {
  const from = "https://acme.example/careers?gh_jid=5555555";
  const others = Array.from({ length: 6 }, (_, i) => `<li><a>Role ${i}</a> ${"details ".repeat(20)}</li>`).join("");
  landing(
    from,
    "https://acme.example/careers",
    `<ul><li><a>QA Engineer</a> ${"details ".repeat(40)}</li>${others}<li><a>Data Analyst</a> This position has been filled.</li></ul>`,
  );
  const verdict = await checkLiveness(from, "QA Engineer");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, true);
});
