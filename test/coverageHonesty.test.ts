import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { expandBoards, type BoardRef } from "../src/core/expandBoards.js";
import { findJobs, fitFindJobs, undatedWarning } from "../src/core/findJobs.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { urlOf } from "./helpers/urlOf.js";
import type { FindJobsResult, Job } from "../src/core/types.js";

/** Regression tests for review b88e0a0 findings 3 to 5 and 7 to 9: bad dates, discovered-board gaps, JOIN's date budget, and answers trimmed to a size limit. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();
const ID = "01010101-aaaa-4aaa-aaaa-010101010101";

const badDates: Array<[BoardRef["source"], string, (date: unknown) => string]> = [
  [
    "ultipro",
    `datetest/${ID}`,
    (date) =>
      JSON.stringify({
        opportunities: [
          { Id: "1", Title: "QA Engineer", PostedDate: NOW },
          { Id: "2", Title: "QA Analyst", PostedDate: date },
        ],
      }),
  ],
  [
    "personio",
    "datetest",
    (date) =>
      `<workzag-jobs>${[
        ["1", "QA Engineer", NOW],
        ["2", "QA Analyst", date],
      ]
        .map(
          ([id, name, at]) =>
            `<position><id>${String(id)}</id><name>${String(name)}</name><createdAt>${String(at)}</createdAt></position>`,
        )
        .join("")}</workzag-jobs>`,
  ],
  [
    "adp",
    ID,
    (date) =>
      JSON.stringify({
        jobRequisitions: [
          { itemID: "1", requisitionTitle: "QA Engineer", postDate: NOW },
          { itemID: "2", requisitionTitle: "QA Analyst", postDate: date },
        ],
      }),
  ],
  [
    "lever",
    "datetest",
    (date) =>
      JSON.stringify([
        { id: "1", text: "QA Engineer", hostedUrl: "https://jobs.lever.co/datetest/1", createdAt: Date.parse(NOW) },
        {
          id: "2",
          text: "QA Analyst",
          hostedUrl: "https://jobs.lever.co/datetest/2",
          createdAt: date === NOW ? Date.parse(NOW) : 9e15,
        },
      ]),
  ],
];

for (const [source, token, body] of badDates) {
  test(`${source}: one unreadable date costs that posting its date, not the board`, async () => {
    let date: unknown = "not-a-date";
    globalThis.fetch = (async () => new Response(body(date))) as typeof fetch;
    const read = () =>
      expandBoards({ boards: [{ source, token }], freshness_hours: 24, max_age_ms: 60_000, defer_salary: true });
    const first = await read();
    const at = (title: string) => first.jobs.find((j) => j.title === title)?.posted_at;
    assert.ok(at("QA Engineer"), first.warnings.join(" | "));
    assert.equal(at("QA Analyst"), null);
    assert.equal(first.meta.boards[0]?.reachable, true);
    assert.match(first.warnings.join(" | "), /1 posting\(s\) state a date that could not be read/);
    resetBoardCache();
    date = NOW;
    assert.equal((await read()).jobs.filter((j) => j.posted_at).length, 2);
  });
}

const joinPage = (items: object[], pageCount = 1) =>
  `<script type="application/json" id="island-page-data">${JSON.stringify({
    pageData: { jobs: { items, pagination: { page: 1, pageCount, total: items.length } } },
  })}</script>`;

/** One JOIN board of undated jobs, each dated from its own page; returns the detail pages that were read. */
function joinBoard(titles: string[]): string[] {
  const read: string[] = [];
  const items = titles.map((title, i) => ({ idParam: `${8000000 + i}-job`, title }));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (!/\/\d{7}-job$/.test(url)) return new Response(joinPage(items));
    read.push(url);
    return new Response(
      `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "x", datePosted: NOW })}</script>`,
    );
  }) as typeof fetch;
  return read;
}

const nurses = Array.from({ length: 40 }, (_, i) => `Nurse ${i}`);

for (const search of [{ roles: ["QA Engineer"], widen_roles: false }, { keywords: ["QA"] }]) {
  test(`JOIN dates the one match behind 40 other jobs, by ${Object.keys(search)[0]}`, async () => {
    const read = joinBoard([...nurses, "QA Engineer"]);
    const result = await expandBoards({
      boards: [{ source: "join", token: "late" }],
      include_undated: false,
      ...search,
    });
    assert.deepEqual(
      result.jobs.map((j) => j.title),
      ["QA Engineer"],
    );
    assert.equal(read.length, 1);
    assert.equal(result.meta.boards_partial, undefined);
  });
}

test("a JOIN board read for one role is read again for another", async () => {
  joinBoard([...nurses, "QA Engineer"]);
  const read = (role: string) =>
    expandBoards({
      boards: [{ source: "join", token: "shared" }],
      roles: [role],
      widen_roles: false,
      include_undated: false,
      max_age_ms: 60_000,
    });
  assert.equal((await read("Nurse")).jobs.length > 0, true);
  assert.equal((await read("QA Engineer")).jobs.length, 1);
});

test("more matching JOIN jobs than the date budget is reported as a partial read", async () => {
  joinBoard(Array.from({ length: 41 }, (_, i) => `QA Engineer ${i}`));
  const result = await expandBoards({
    boards: [{ source: "join", token: "big" }],
    roles: ["QA Engineer"],
    widen_roles: false,
  });
  assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /40 of 41/);
});

/** find_jobs fed one stale search hit on a JOIN board whose other pages answer as given. */
async function findThroughSearch(second: () => Response) {
  const old = { idParam: "8111111-qa-engineer", title: "QA Engineer", createdAt: "2020-01-01T00:00:00Z" };
  const hit = "https://join.com/companies/limited/8111111-qa-engineer";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === "https://join.com/companies/limited") return new Response(joinPage([old], 2));
    if (url.endsWith("?page=2")) return second();
    return new Response(
      `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "QA Engineer", datePosted: "2020-01-01" })}</script>`,
    );
  }) as typeof fetch;
  return findJobs(
    { roles: ["QA Engineer"], sources: ["join"], use_catalog: false },
    {
      provider: {
        name: "brave-api",
        search: async () => [{ url: hit, title: "QA Engineer", snippet: "", source: "join" }],
      } as never,
    },
  );
}

test("find_jobs says when a board it found through search was read only in part", async () => {
  const result = await findThroughSearch(() => new Response("<html>not a listing</html>"));
  assert.equal(result.jobs.length, 0);
  const said = result.warnings.join(" | ");
  assert.match(said, /join:limited \(page 2 of 2/);
  assert.match(said, /not evidence/);
  assert.doesNotMatch(said, /No live postings matched this search in the requested window/);
  assert.equal(result.meta.discovered_boards?.partial, 1);
});

test("find_jobs may call a fully read board empty", async () => {
  const result = await findThroughSearch(() => new Response(joinPage([], 1)));
  // An empty promised page is itself a gap, so a complete read needs the second page to carry a posting.
  assert.match(result.warnings.join(" | "), /not evidence/);
  const complete = await findThroughSearch(
    () => new Response(joinPage([{ idParam: "8222222-nurse", title: "Nurse", createdAt: "2020-01-01T00:00:00Z" }], 2)),
  );
  assert.match(complete.warnings.join(" | "), /No live postings matched this search in the requested window/);
});

const job = (n: number, dated = true): Job => ({
  id: `j${n}`,
  title: `QA Engineer ${n}`,
  company: `Company ${n}`,
  location: "Remote",
  remote: true,
  posted_at: dated ? NOW : null,
  freshness_confidence: dated ? "high" : "low",
  source: "greenhouse",
  apply_url: `https://job-boards.greenhouse.io/c${n}/jobs/${n}`,
  snippet: "",
  salary: null,
  link_status: "confirmed",
});
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2));
const answer = (jobs: Job[], warnings: string[]): FindJobsResult => ({
  jobs,
  warnings,
  meta: {
    provider: "fixture",
    queried_sources: ["greenhouse"],
    counts: {
      raw_hits: 1,
      after_dedupe: 1,
      after_freshness: 1,
      after_liveness: 1,
      returned: jobs.length,
      unverified_live: 0,
    },
    unverified_urls: [],
    elapsed_ms: 1,
  },
});
const LONG = `Unknown source(s) ignored: ${Array.from({ length: 100 }, (_, i) => `made-up-slug-${i}`).join(", ")}.`;

for (const count of [0, 1]) {
  test(`a long diagnostic gives way before ${count} job(s) do`, () => {
    const fit = fitFindJobs(answer(count ? [job(1)] : [], [LONG]), 1_600);
    assert.ok(fit, "an answer still fits");
    assert.ok(size(fit) <= 1_600);
    assert.equal(fit.jobs.length, count);
    assert.equal(fit.meta.omitted_jobs, undefined);
    assert.ok(!fit.warnings.some((w) => /left off this answer/.test(w)));
    assert.match(fit.warnings.join(" | "), /Unknown source\(s\) ignored.*shortened/);
  });
}

test("a coverage warning outlives a routine one when only one fits", () => {
  const gap = "1 board(s) were read only in part, so postings or dates on them are missing here: join:limited.";
  const result = answer([job(1)], ["Collapsed 3 duplicate posting(s) of the same role.".padEnd(230, "."), gap]);
  const fit = fitFindJobs(result, size(answer([job(1)], [gap])) + 150)!;
  assert.equal(fit.jobs.length, 1);
  assert.ok(fit.warnings.includes(gap), fit.warnings.join(" | "));
});

test("a trimmed answer counts only the undated jobs it still carries", () => {
  const jobs = [job(1), job(2), job(3, false), job(4, false)];
  const result = answer(jobs, [undatedWarning(2)]);
  const fit = fitFindJobs(result, size(answer(jobs.slice(0, 3), [undatedWarning(1)])) + 300)!;
  assert.equal(fit.jobs.length, 3);
  assert.ok(fit.warnings.includes(undatedWarning(1)), fit.warnings.join(" | "));
  assert.ok(!fit.warnings.includes(undatedWarning(2)));
});

const CAP = 4_500;
test("a rejected sweep keeps its reason and the running ids under a small cap", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], full_sweep: true },
    {
      maxBytes: CAP,
      startFullSweep: () => ({
        id: "",
        status: "rejected",
        rejection_reason: "Too many sweeps running.",
        active_sweeps: ["abc", "def"],
      }),
    },
  );
  assert.ok(size(plan) <= CAP, `${size(plan)} bytes`);
  assert.equal(plan.sweep_rejection_reason, "Too many sweeps running.");
  assert.deepEqual(plan.active_sweeps, ["abc", "def"]);
});

test("unknown sources and blank roles keep their explanation under a small cap", () => {
  const bad = runPlanSearch({ roles: ["QA Engineer"], sources: ["nonesuch"], full_sweep: true }, { maxBytes: CAP });
  assert.ok(size(bad) <= CAP, `${size(bad)} bytes`);
  assert.match(bad.guidance[0]!, /No catalog sweep was started/);
  const blank = runPlanSearch({ roles: [" "], full_sweep: true }, { maxBytes: CAP });
  assert.ok(size(blank) <= CAP, `${size(blank)} bytes`);
  assert.match(blank.guidance[0]!, /No roles were provided/);
});
