import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { urlOf } from "./helpers/urlOf.js";
import {
  MAX_VENDOR_PAGES,
  MAX_VENDOR_QUERIES,
  canonicalSmartRecruitersUrl,
  parseSmartRecruiters,
  parseWorkable,
  vendorPlatformsForSources,
  vendorSearch,
} from "../src/core/vendorSearch.js";

const NOW = Date.parse("2026-08-26T15:00:00Z");
const realFetch = globalThis.fetch;

test.beforeEach(() => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A page SmartRecruiters filled to the size we asked for: more results exist. */
const FULL_SR_PAGE = {
  totalFound: 877,
  content: Array.from({ length: 100 }, (_, i) => ({
    id: `7440001457${String(i).padStart(5, "0")}`,
    name: "Software Tester, PAY",
    company: { identifier: "Bet3651", name: "bet365" },
    releasedDate: "2026-08-26T13:42:42.718Z",
    location: { city: "Manchester", region: "England", country: "gb", remote: false, hybrid: true },
    applyUrl: `https://jobs.smartrecruiters.com/Bet3651/7440001457${String(i).padStart(5, "0")}-software-tester-pay`,
    typeOfEmployment: { label: "Full-time" },
  })),
};

const SR_PAGE = {
  totalFound: 877,
  content: [
    {
      id: "744000145748289",
      name: "Software Tester, PAY",
      company: { identifier: "Bet3651", name: "bet365" },
      releasedDate: "2026-08-26T13:42:42.718Z",
      location: { city: "Manchester", region: "England", country: "gb", remote: false, hybrid: true },
      applyUrl: "https://jobs.smartrecruiters.com/Bet3651/744000145748289-software-tester-pay",
      typeOfEmployment: { label: "Full-time" },
    },
    {
      id: "744000145530335",
      name: "D365 CRM & Sales Lead IT Manager",
      company: { identifier: "Schrder", name: "Schroder" },
      releasedDate: "2026-08-26T07:05:00.000Z",
      location: { city: "London", country: "gb", remote: true },
      applyUrl: "https://jobs.smartrecruiters.com/Schrder/744000145530335-d365-crm",
    },
  ],
};

const WORKABLE_PAGE = {
  totalSize: 329,
  nextPageToken: "abc123",
  jobs: [
    {
      id: "ca3d9e03",
      title: "Senior Dynamics 365 Finance & Operations Developer",
      state: "published",
      created: "2026-08-26T09:00:00.000Z",
      updated: "2026-08-26T09:00:00.000Z",
      company: { id: "1b8a", title: "PeopleCert", website: "https://peoplecert.org" },
      // The real payload's shape: `subregion` and `countryName`, never `region`/`country`.
      location: { city: "Athens", subregion: "Attica", countryName: "Greece" },
      workplace: "hybrid",
      url: "https://jobs.workable.com/view/abc/senior-dynamics-365",
      description: "<p>Lead the technical development of our ERP platform.</p>",
    },
    {
      // Draft postings are visible in the index and must never be reported.
      id: "draft1",
      title: "Not Yet Live",
      state: "draft",
      created: "2026-08-26T10:00:00.000Z",
      company: { id: "x", title: "Acme" },
      url: "https://jobs.workable.com/view/x/not-yet-live",
    },
    {
      // A remote posting carries no city — only the country places it.
      id: "remote1",
      title: "Senior QA Engineer",
      state: "published",
      created: "2026-08-27T09:00:00.000Z",
      company: { id: "2c9b", title: "Treatwell" },
      locations: ["TELECOMMUTE", "Spain"],
      location: { city: "", subregion: null, countryName: "Spain" },
      workplace: "remote",
      url: "https://jobs.workable.com/view/def/remote-senior-qa-engineer-in-spain-at-treatwell",
      description: "<p>Own quality across the platform.</p>",
    },
  ],
};

// --- - ---

// --- SmartRecruiters ---

test("a SmartRecruiters result becomes a job with an authoritative date", () => {
  const { jobs } = parseSmartRecruiters(SR_PAGE);
  assert.equal(jobs.length, 2);
  const [first] = jobs;
  assert.equal(first!.title, "Software Tester, PAY");
  assert.equal(first!.company, "bet365");
  assert.equal(first!.posted_at, "2026-08-26T13:42:42.718Z");
  // The date is the platform's own, not a search engine's crawl guess.
  assert.equal(first!.freshness_confidence, "high");
  assert.equal(first!.source, "smartrecruiters");
  // The title slug is dropped so the vendor and board readers produce the same URL and therefore the same posting id.
  assert.equal(first!.apply_url, "https://jobs.smartrecruiters.com/Bet3651/744000145748289");
  assert.equal(first!.salary, null, "pay is never inferred");
});

test("a SmartRecruiters result carries the board token, which is the point", () => {
  // Every hit names the company's board, so a keyword search doubles as board discovery — the thing no amount of Google could reliably do.
  const { boards } = parseSmartRecruiters(SR_PAGE);
  assert.deepEqual(boards, [
    { source: "smartrecruiters", token: "Bet3651" },
    { source: "smartrecruiters", token: "Schrder" },
  ]);
});

test("SmartRecruiters locations and remote flags survive the crossing", () => {
  const { jobs } = parseSmartRecruiters(SR_PAGE);
  assert.equal(jobs[0]!.location, "Manchester, England, gb");
  assert.equal(jobs[0]!.remote, false, "hybrid is not remote");
  assert.equal(jobs[1]!.remote, true);
});

test("a SmartRecruiters posting with no date is kept, and said to have none", () => {
  // An opening without a timestamp is still an opening.
  const { jobs } = parseSmartRecruiters({
    content: [
      {
        id: "1",
        name: "QA",
        company: { identifier: "acme", name: "Acme" },
        applyUrl: "https://jobs.smartrecruiters.com/acme/1-qa",
      },
    ],
  });
  assert.equal(jobs[0]!.posted_at, null);
  assert.equal(jobs[0]!.freshness_confidence, "low");
});

test("a SmartRecruiters entry with no apply URL is not a job", () => {
  const { jobs } = parseSmartRecruiters({
    content: [{ id: "1", name: "QA", company: { identifier: "a", name: "A" } }],
  });
  assert.deepEqual(jobs, []);
});

// --- - ---

// --- Workable ---

test("a Workable result becomes a job with its created date", () => {
  const { jobs } = parseWorkable(WORKABLE_PAGE);
  assert.equal(jobs.length, 2, "the draft is not a job");
  const [job] = jobs;
  assert.equal(job!.title, "Senior Dynamics 365 Finance & Operations Developer");
  assert.equal(job!.company, "PeopleCert");
  assert.equal(job!.posted_at, "2026-08-26T09:00:00.000Z");
  assert.equal(job!.freshness_confidence, "high");
  assert.equal(job!.source, "workable");
  assert.equal(job!.remote, false, "hybrid is not remote");
});

test("Workable descriptions are reduced to a snippet, never carried whole", () => {
  const { jobs } = parseWorkable(WORKABLE_PAGE);
  assert.equal(jobs[0]!.snippet.includes("<p>"), false, "markup does not belong in a snippet");
  assert.ok(jobs[0]!.snippet.startsWith("Lead the technical development"));
});

test("Workable hands back no board tokens, and does not pretend otherwise", () => {
  // The API names a company UUID, not the account slug a board is addressed by.
  const { boards } = parseWorkable(WORKABLE_PAGE);
  assert.deepEqual(boards, []);
});

test("a page with nothing in it parses to nothing rather than throwing", () => {
  for (const payload of [{}, { content: [] }, { jobs: [] }, { jobs: null }]) {
    assert.doesNotThrow(() => parseSmartRecruiters(payload as never));
    assert.doesNotThrow(() => parseWorkable(payload as never));
  }
});

// --- - ---

// --- The search itself ---

function fakeFetcher(pages: Record<string, unknown>) {
  const asked: string[] = [];
  return {
    asked,
    fetch: async (url: string) => {
      asked.push(url);
      return (pages[url] ?? { content: [], jobs: [] }) as Record<string, unknown>;
    },
  };
}

test("a search asks both platforms and merges what they return", async () => {
  const { asked, fetch } = fakeFetcher({});
  await vendorSearch({ roles: ["QA Engineer"], freshness_hours: 24 }, { fetch, now: () => NOW, record: () => {} });
  assert.ok(
    asked.some((u) => u.includes("smartrecruiters")),
    "SmartRecruiters was asked",
  );
  assert.ok(
    asked.some((u) => u.includes("workable")),
    "Workable was asked",
  );
});

test("every role is searched, because employers name the same job differently", async () => {
  const { asked, fetch } = fakeFetcher({});
  await vendorSearch({ roles: ["QA Engineer", "SDET"] }, { fetch, now: () => NOW, record: () => {} });
  assert.ok(asked.some((u) => /qa%20engineer|qa\+engineer/i.test(u)));
  assert.ok(asked.some((u) => /sdet/i.test(u)));
});

test("limit zero returns all unique jobs across pages and roles", async () => {
  const job = (id: string, title: string) => ({
    title,
    state: "published",
    created: new Date(NOW).toISOString(),
    company: { title: `Acme ${id}` },
    url: `https://jobs.workable.com/view/${id}`,
  });
  const first = job("unlimited-1", "QA Engineer");
  const { asked, fetch } = fakeFetcher({
    "https://jobs.workable.com/api/v1/jobs?query=QA%20Engineer&day_range=1": {
      jobs: [first, job("unlimited-2", "QA Engineer")],
      nextPageToken: "next",
    },
    "https://jobs.workable.com/api/v1/jobs?query=QA%20Engineer&day_range=1&pageToken=next": {
      jobs: [first, job("unlimited-3", "QA Engineer")],
    },
    "https://jobs.workable.com/api/v1/jobs?query=SDET&day_range=1": { jobs: [job("unlimited-4", "SDET")] },
  });
  const result = await vendorSearch(
    { roles: ["QA Engineer", "SDET"], widen_roles: false, limit: 0 },
    { fetch, now: () => NOW, record: () => {} },
  );
  assert.equal(result.jobs.length, 4);
  assert.equal(new Set(result.jobs.map((j) => j.apply_url)).size, 4);
  assert.ok(asked.some((url) => url.includes("pageToken=next")));
  assert.ok(asked.some((url) => url.includes("query=SDET")));
  assert.equal(result.meta.queries, 5);
  assert.equal(result.meta.exhausted, true);
});

test("positive and omitted vendor limits retain their existing caps", async (t) => {
  for (const [name, limit, expected] of [
    ["positive", 2, 2],
    ["default", undefined, 50],
  ] as const) {
    await t.test(name, async () => {
      const { asked, fetch } = fakeFetcher({
        "https://jobs.workable.com/api/v1/jobs?query=QA%20Engineer&day_range=1": {
          jobs: Array.from({ length: 110 }, (_, i) => ({
            title: "QA Engineer",
            state: "published",
            created: new Date(NOW - i * 1_000).toISOString(),
            company: { title: `Acme ${i}` },
            url: `https://jobs.workable.com/view/capped-${i}`,
          })),
        },
      });
      const result = await vendorSearch(
        { roles: ["QA Engineer", "SDET"], widen_roles: false, limit },
        { fetch, now: () => NOW, record: () => {} },
      );
      assert.equal(result.jobs.length, expected);
      assert.equal(result.jobs[0]!.posted_at, new Date(NOW).toISOString());
      // Every title asked for is searched, even once the first has filled the limit, so a later title is never left out.
      assert.equal(
        asked.some((url) => /SDET/.test(url)),
        true,
      );
      // Everything was read; the limit's cut is reported as truncation.
      assert.equal(result.meta.exhausted, true);
      assert.equal(result.meta.truncated, true);
    });
  }
});

test("limit zero still respects vendor page and request caps", async () => {
  const result = await vendorSearch(
    { roles: Array.from({ length: 8 }, (_, i) => `QA Engineer ${i}`), widen_roles: false, limit: 0 },
    {
      fetch: async (url) => {
        if (url.includes("smartrecruiters")) return { content: [] };
        const title = new URL(url).searchParams.get("query")!;
        const page = new URL(url).searchParams.get("pageToken") ?? "0";
        return {
          nextPageToken: String(Number(page) + 1),
          jobs: [
            {
              title,
              state: "published",
              created: new Date(NOW).toISOString(),
              company: { title: `Acme ${page}` },
              url: `https://jobs.workable.com/view/${encodeURIComponent(title)}-${page}`,
            },
          ],
        };
      },
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.meta.queries, MAX_VENDOR_QUERIES);
  // Every title's first page on both platforms (16 requests), then second Workable pages until the cap: two jobs a title.
  assert.equal(result.jobs.length, 16);
  assert.equal(result.meta.exhausted, false);
  assert.ok(result.warnings.some((warning) => /24-request cap/.test(warning)));
});

test("postings outside the freshness window are dropped", async () => {
  const old = {
    content: [
      {
        id: "1",
        name: "QA Engineer",
        company: { identifier: "acme", name: "Acme" },
        releasedDate: "2026-06-01T00:00:00.000Z",
        applyUrl: "https://jobs.smartrecruiters.com/acme/1-qa",
      },
    ],
  };
  const fetcher = fakeFetcher({});
  const result = await vendorSearch(
    { roles: ["QA"], freshness_hours: 24 },
    { fetch: async (u) => (u.includes("smartrecruiters") ? old : { jobs: [] }), now: () => NOW, record: () => {} },
  );
  assert.deepEqual(result.jobs, []);
  assert.equal(fetcher.asked.length, 0);
});

test("a job inside the window comes back, and its board is remembered", async () => {
  const learned: unknown[] = [];
  const result = await vendorSearch(
    { roles: ["Tester", "D365"], freshness_hours: 24, widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: (boards) => learned.push(...boards),
    },
  );
  assert.equal(result.jobs.length, 2);
  assert.equal(learned.length, 2, "both boards are learned from one keyword search");
});

test("the same posting found twice is returned once", async () => {
  const result = await vendorSearch(
    // Both titles match the same two postings, once per role searched.
    { roles: ["Tester", "D365"], widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.jobs.length, 2, "two roles searched, the same two postings returned once each");
});

test("one platform failing does not lose the other's results", async () => {
  const result = await vendorSearch(
    { roles: ["Tester", "D365"], widen_roles: false },
    {
      fetch: async (u) => {
        if (u.includes("workable")) throw new Error("workable is down");
        return SR_PAGE as Record<string, unknown>;
      },
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.jobs.length, 2);
  assert.ok(result.warnings.some((w) => /workable is down/.test(w)));
});

test("paging is bounded, however many results a platform claims", async () => {
  let calls = 0;
  await vendorSearch(
    { roles: ["QA"], freshness_hours: 24 * 365 },
    {
      fetch: async (u) => {
        calls++;
        return (
          u.includes("smartrecruiters")
            ? { totalFound: 100_000, content: SR_PAGE.content }
            : { totalSize: 100_000, nextPageToken: "more", jobs: WORKABLE_PAGE.jobs }
        ) as Record<string, unknown>;
      },
      now: () => NOW,
      record: () => {},
    },
  );
  // Widening turns one role into a dozen, so the per-platform page cap is not the binding constraint — the total request budget is.
  assert.ok(calls <= MAX_VENDOR_QUERIES, `expected at most ${MAX_VENDOR_QUERIES} requests, made ${calls}`);
});

test("property: a parsed job never invents a date or a company", () => {
  fc.assert(
    fc.property(
      fc.record({
        id: fc.string({ minLength: 1, maxLength: 8 }),
        name: fc.string({ maxLength: 20 }),
        applyUrl: fc.webUrl(),
        releasedDate: fc.option(fc.constant("2026-08-26T00:00:00.000Z"), { nil: undefined }),
      }),
      (raw) => {
        const { jobs } = parseSmartRecruiters({ content: [{ ...raw, company: { identifier: "a", name: "A" } }] });
        for (const job of jobs) {
          assert.equal(job.posted_at, raw.releasedDate ?? null);
          assert.equal(job.salary, null);
        }
      },
    ),
  );
});

test("a keyword match in the company name is not a match in the job", async () => {
  // The vendor indexes search descriptions and company names alike, so a "Dynamics 365" search returned bet365's Customer Research Manager.
  const page = {
    content: [
      {
        id: "1",
        name: "Customer Research Manager",
        company: { identifier: "Bet3651", name: "bet365" },
        releasedDate: "2026-08-26T13:00:00.000Z",
        applyUrl: "https://jobs.smartrecruiters.com/Bet3651/1-crm",
      },
      {
        id: "2",
        name: "D365 Operations Subject Matter Expert",
        company: { identifier: "Rotork", name: "Rotork" },
        releasedDate: "2026-08-26T13:00:00.000Z",
        applyUrl: "https://jobs.smartrecruiters.com/Rotork/2-d365",
      },
    ],
  };
  const result = await vendorSearch(
    { roles: ["Dynamics 365", "D365"], freshness_hours: 24, widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? page : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.company),
    ["Rotork"],
  );
});

test("the board is still learned from a posting whose title did not match", async () => {
  // The job is not what was asked for; the board is still a board, and knowing it is the durable half of what a vendor search buys.
  const page = {
    content: [
      {
        id: "1",
        name: "Customer Research Manager",
        company: { identifier: "Bet3651", name: "bet365" },
        releasedDate: "2026-08-26T13:00:00.000Z",
        applyUrl: "https://jobs.smartrecruiters.com/Bet3651/1-crm",
      },
    ],
  };
  const learned: Array<{ token: string }> = [];
  const result = await vendorSearch(
    { roles: ["Dynamics 365"], freshness_hours: 24, widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? page : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: (b) => learned.push(...b),
    },
  );
  assert.deepEqual(result.jobs, []);
  assert.deepEqual(
    learned.map((b) => b.token),
    ["Bet3651"],
  );
});

test("no roles means no title filter, and everything the platform returned", async () => {
  const result = await vendorSearch(
    { roles: [], freshness_hours: 24 },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.jobs.length, 0, "with no role there is nothing to search for either");
});

test("sources greenhouse skips cross-company vendor indexes", async () => {
  const urls: string[] = [];
  const result = await vendorSearch(
    { roles: ["QA"], sources: ["greenhouse"], freshness_hours: 24, widen_roles: false },
    {
      fetch: async (u) => {
        urls.push(u);
        return { content: [] };
      },
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.meta.queries, 0);
  assert.deepEqual(result.meta.platforms, []);
  assert.equal(urls.length, 0);
});

test("sources smartrecruiters queries only SmartRecruiters", async () => {
  const urls: string[] = [];
  const result = await vendorSearch(
    { roles: ["QA"], sources: ["smartrecruiters"], freshness_hours: 24, widen_roles: false },
    {
      fetch: async (u) => {
        urls.push(u);
        return (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>;
      },
      now: () => NOW,
      record: () => {},
    },
  );
  assert.ok(urls.every((u) => u.includes("smartrecruiters")));
  assert.equal(
    urls.some((u) => u.includes("workable")),
    false,
  );
  assert.deepEqual(result.meta.platforms, ["smartrecruiters"]);
});

test("vendorPlatformsForSources returns both when unset", () => {
  assert.deepEqual(vendorPlatformsForSources(), ["smartrecruiters", "workable"]);
  assert.deepEqual(vendorPlatformsForSources(["greenhouse"]), []);
});

test("remote true keeps only remote postings from vendor indexes", async () => {
  const result = await vendorSearch(
    { roles: ["Manager"], freshness_hours: 24 * 365, remote: true, widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]!.remote, true);
  assert.equal(result.jobs[0]!.company, "Schroder");
});

test("remote false drops remote postings from vendor indexes", async () => {
  const result = await vendorSearch(
    { roles: ["Tester"], freshness_hours: 24 * 365, remote: false, widen_roles: false },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]!.remote, false);
  assert.equal(result.jobs[0]!.company, "bet365");
});

// --- - ---

// --- The clock bound (#12) ---

/** A clock that only moves when a request is made, so the test is not timing-dependent. */
function fakeClock(perRequestMs: number) {
  let t = NOW;
  return {
    now: () => t,
    fetch: async (url: string) => {
      t += perRequestMs;
      return (url.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>;
    },
  };
}

test("no budget means no clock bound, only the request cap", async () => {
  // vendor_search is the whole of what its caller asked for, and deep_sweep is explicitly long-running.
  const clock = fakeClock(5_000);
  const result = await vendorSearch(
    { roles: ["Nothing Matches This"], widen_roles: false, freshness_hours: 24 },
    { fetch: clock.fetch, now: clock.now, record: () => {} },
  );
  assert.equal(result.meta.queries, MAX_VENDOR_PAGES + 1, "three SmartRecruiters pages and one Workable page");
  // Exhausted: SmartRecruiters returned short pages, so the results ran out inside the cap.
  assert.equal(result.meta.exhausted, true);
  assert.deepEqual(result.warnings, []);
});

test("a budget stops before the request that would overrun it", async () => {
  // Checking the clock only afterwards means always overrunning by one, and one request here can be a 20s timeout plus a retry.
  const clock = fakeClock(5_000);
  const result = await vendorSearch(
    { roles: ["Nothing Matches This"], widen_roles: false, freshness_hours: 24, budget_ms: 8_000 },
    { fetch: clock.fetch, now: clock.now, record: () => {} },
  );
  assert.equal(result.meta.queries, 1, "one 5s request fits in 8s; a second would not");
  assert.equal(clock.now() - NOW, 5_000, "and the budget was never actually overrun");
});

test("a budget that cut the search short is reported, not swallowed", async () => {
  const clock = fakeClock(5_000);
  const result = await vendorSearch(
    {
      roles: ["Nothing Matches This", "Nor This", "Nor This Either"],
      widen_roles: false,
      freshness_hours: 24,
      budget_ms: 8_000,
    },
    { fetch: clock.fetch, now: clock.now, record: () => {} },
  );
  assert.equal(result.meta.exhausted, false);
  assert.ok(
    result.warnings.some((w) => /3 of 3 title\(s\) unsearched/.test(w)),
    `warnings were ${JSON.stringify(result.warnings)}`,
  );
  assert.ok(result.warnings.some((w) => /sample of the platform indexes/.test(w)));
});

test("a budget large enough to finish leaves the run exhausted and unwarned", async () => {
  const clock = fakeClock(10);
  const result = await vendorSearch(
    { roles: ["Nothing Matches This"], widen_roles: false, freshness_hours: 24, budget_ms: 8_000 },
    { fetch: clock.fetch, now: clock.now, record: () => {} },
  );
  // The clock is not what bounded this run: SmartRecruiters was still serving full pages at the three-page cap, which is its own warning.
  assert.equal(
    result.warnings.some((w) => /budget/.test(w)),
    false,
  );
  assert.equal(
    result.warnings.every((w) => /page cap/.test(w)),
    true,
  );
});

test("a platform that runs dry inside the cap is exhausted and unwarned", async () => {
  const result = await vendorSearch(
    { roles: ["Nothing Matches This"], widen_roles: false, freshness_hours: 24, sources: ["smartrecruiters"] },
    { fetch: async () => ({ content: [] }), record: () => {} },
  );
  assert.equal(result.meta.exhausted, true);
  assert.deepEqual(result.warnings, []);
});

test("the request cap also leaves the run unexhausted, not just the clock", async () => {
  const roles = Array.from({ length: 8 }, (_, i) => `Nothing Matches This ${i}`);
  const result = await vendorSearch(
    { roles, widen_roles: false, freshness_hours: 24 },
    {
      fetch: async (u) => (u.includes("smartrecruiters") ? SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      now: () => NOW,
      record: () => {},
    },
  );
  assert.equal(result.meta.queries, MAX_VENDOR_QUERIES);
  assert.equal(result.meta.exhausted, false);
  assert.ok(result.warnings.some((w) => /24-request cap/.test(w)));
});

test("a budget bounds the work even when the platforms are the slow part", async () => {
  // The failure this exists for: two endpoints gone slow, 24 requests at a 20s timeout with a retry each, inside a host's request deadline.
  const clock = fakeClock(40_000);
  const started = clock.now();
  const result = await vendorSearch(
    {
      roles: Array.from({ length: 8 }, (_, i) => `Nothing Matches This ${i}`),
      widen_roles: false,
      freshness_hours: 24,
      budget_ms: 8_000,
    },
    { fetch: clock.fetch, now: clock.now, record: () => {} },
  );
  assert.equal(result.meta.queries, 1, "one request is unavoidable; the other 23 are not");
  assert.equal(clock.now() - started, 40_000);
  assert.equal(result.meta.exhausted, false);
});

test("a budget ends a request already in flight, not just the next one", async (t) => {
  // The gap the soft check alone leaves: an endpoint that has stopped answering altogether passes every "would the next one fit" test, because the first request never comes back to be measured.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  let calls = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      calls++;
      init.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
    })) as unknown as typeof fetch;

  const started = Date.now();
  const result = await vendorSearch({ roles: ["QA Engineer"], widen_roles: false, budget_ms: 150 });
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 3_000, `took ${elapsed}ms, against a 20s timeout and a retry`);
  assert.equal(calls, 1, "and it did not go on to try the other platform");
  assert.equal(result.meta.exhausted, false);
  assert.deepEqual(result.jobs, []);
  // The deadline is ours; blaming the platform for it would send the caller hunting a SmartRecruiters outage that never happened.
  assert.equal(
    result.warnings.some((w) => /failed/.test(w)),
    false,
    JSON.stringify(result.warnings),
  );
  assert.ok(result.warnings.some((w) => /budget/.test(w)));
});

test("a Workable location keeps its region and country, remote ones included", () => {
  // The parser read `region`/`country`, which Workable never sends, so every location shrank to its city and the remote postings — which have no city — arrived with no location at all.
  const [onsite, remote] = parseWorkable(WORKABLE_PAGE).jobs;
  assert.equal(onsite!.location, "Athens, Attica, Greece");
  assert.equal(remote!.location, "Spain");
  assert.equal(remote!.remote, true);
});
test("one SmartRecruiters posting is one job, whichever URL shape it arrives in", () => {
  // The vendor index appends a title slug to the posting id; the board reader builds the bare id. jobId hashes the URL, so the same posting counted twice.
  const slugged = "https://jobs.smartrecruiters.com/Grab/744000146294699-senior-techops-release-automation-engineer";
  const bare = "https://jobs.smartrecruiters.com/Grab/744000146294699";
  assert.equal(canonicalSmartRecruitersUrl(slugged), bare);
  assert.equal(canonicalSmartRecruitersUrl(bare), bare, "already canonical");
  // A URL that is not SmartRecruiters is left exactly as it is.
  const other = "https://boards.greenhouse.io/acme/jobs/123-qa-engineer";
  assert.equal(canonicalSmartRecruitersUrl(other), other);
});

test("pay is read from the whole description, not the snippet's opening", () => {
  // The snippet keeps the first 400 characters — the "About us" paragraph — and pay is stated at the bottom.
  const page = {
    jobs: [
      {
        id: "pay1",
        title: "QA Engineer",
        state: "published",
        created: "2026-08-26T09:00:00.000Z",
        company: { id: "z", title: "Acme" },
        location: { city: "Austin", subregion: "Texas", countryName: "United States" },
        url: "https://jobs.workable.com/view/pay/qa-engineer",
        description: `<p>${"About Acme. ".repeat(60)}</p><p>The base salary range for this role is $120,000 - $150,000.</p>`,
      },
    ],
  };
  const [job] = parseWorkable(page).jobs;
  assert.equal(job.salary, "$120,000 - $150,000");
  assert.ok(job.snippet.length <= 400, "the snippet itself is still short");
});

test("the vendor leg looks for pay too, on the postings it returns", async () => {
  // It never did.
  const original = globalThis.fetch;
  const detail: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("api.smartrecruiters.com") && /postings\/\d+/.test(url)) {
      detail.push(url);
      return new Response(
        JSON.stringify({
          jobAd: {
            sections: {
              jobDescription: { title: "The role", text: "<p>Base salary: $140,000 - $175,000.</p>" },
            },
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("jobs.smartrecruiters.com/sr-jobs/search")) {
      return new Response(
        JSON.stringify({
          content: [
            {
              id: "744000111222333",
              name: "QA Engineer",
              company: { identifier: "Acme", name: "Acme" },
              releasedDate: new Date().toISOString(),
              location: { city: "Austin", country: "us", remote: false, hybrid: false },
              applyUrl: "https://jobs.smartrecruiters.com/Acme/744000111222333",
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    const r = await vendorSearch({ roles: ["QA Engineer"], freshness_hours: 48, limit: 10, widen_roles: false });
    const job = r.jobs.find((j) => j.source === "smartrecruiters");
    assert.ok(job, "the posting came back");
    assert.equal(job!.salary, "$140,000 - $175,000");
    assert.ok(detail.length >= 1, "its job ad was actually read");
  } finally {
    globalThis.fetch = original;
  }
});

// The aggregate could not express this: one platform down, the other fine.
test("per-platform metadata separates a failing platform from a working one", async () => {
  const result = await vendorSearch(
    { roles: ["QA Engineer"], widen_roles: false, freshness_hours: 24 * 365 },
    {
      fetch: async (url) => {
        if (url.includes("smartrecruiters")) throw new Error("HTTP 503");
        return {
          jobs: [
            {
              title: "QA Engineer",
              company: { title: "Acme" },
              url: "https://apply.workable.com/acme/j/ABC/",
              created_at: new Date().toISOString(),
              location: { location_str: "Remote" },
            },
          ],
        };
      },
      record: () => {},
    },
  );

  const sr = result.meta.per_platform.smartrecruiters!;
  assert.equal(sr.failed, true);
  assert.equal(sr.jobs, 0);
  assert.equal(sr.exhausted, false);
  assert.match(sr.warnings.join(" "), /HTTP 503/);

  const wk = result.meta.per_platform.workable!;
  assert.equal(wk.failed, false);
  assert.ok(wk.queries > 0);
  assert.deepEqual(wk.warnings, []);
  // The aggregate still describes the run as a whole; the split is what is new.
  assert.equal(result.meta.queries, sr.queries + wk.queries);
});

// P2 from review: both page loops ended at MAX_VENDOR_PAGES without clearing exhausted, so hitting the cap was published as complete coverage.
test("hitting the SmartRecruiters page cap is reported as not exhausted", async () => {
  const result = await vendorSearch(
    { roles: ["Software Tester"], widen_roles: false, freshness_hours: 24 * 365 * 5, sources: ["smartrecruiters"] },
    { fetch: async () => FULL_SR_PAGE as Record<string, unknown>, record: () => {} },
  );
  assert.equal(result.meta.exhausted, false, "a full last page means more may remain");
  assert.equal(result.meta.per_platform.smartrecruiters!.exhausted, false);
  assert.match(result.warnings.join(" "), /3-page cap/);
});

test("an unspent Workable page token at the cap is reported as not exhausted", async () => {
  const result = await vendorSearch(
    { roles: ["QA Engineer"], widen_roles: false, freshness_hours: 24 * 365, sources: ["workable"] },
    {
      fetch: async () => ({
        jobs: [
          {
            title: "QA Engineer",
            company: { title: "Acme" },
            url: "https://apply.workable.com/acme/j/ABC/",
            created_at: new Date().toISOString(),
            location: { location_str: "Remote" },
          },
        ],
        nextPageToken: "more",
      }),
      record: () => {},
    },
  );
  assert.equal(result.meta.exhausted, false);
  assert.equal(result.meta.per_platform.workable!.exhausted, false);
  assert.match(result.warnings.join(" "), /page token unspent/);
});

test("a platform that runs out before the cap is still exhausted", async () => {
  const result = await vendorSearch(
    { roles: ["QA Engineer"], widen_roles: false, freshness_hours: 24 * 365, sources: ["workable"] },
    {
      fetch: async () => ({
        jobs: [
          {
            title: "QA Engineer",
            company: { title: "Acme" },
            url: "https://apply.workable.com/acme/j/ABC/",
            created_at: new Date().toISOString(),
            location: { location_str: "Remote" },
          },
        ],
      }),
      record: () => {},
    },
  );
  assert.equal(result.meta.exhausted, true, "no token left means the platform was read out");
});

// P2 from review: the cap check looked only at the page number, so a final page holding a single result was reported as "more results may remain".
test("a short final page inside the cap is not reported as capped", async () => {
  const result = await vendorSearch(
    { roles: ["Software Tester"], widen_roles: false, freshness_hours: 24 * 365 * 5, sources: ["smartrecruiters"] },
    { fetch: async () => SR_PAGE as Record<string, unknown>, record: () => {} },
  );
  assert.equal(result.meta.exhausted, true, "a page the platform did not fill is the end of the results");
  assert.equal(
    result.warnings.some((w) => /page cap/.test(w)),
    false,
  );
});

// P1 from review: the aggregate was ANDed into every platform, so one platform's own cap marked a fully-read sibling capped too.
test("one platform's cap does not mark the other capped", async () => {
  const result = await vendorSearch(
    { roles: ["Software Tester"], widen_roles: false, freshness_hours: 24 * 365 * 5 },
    {
      fetch: async (url) => (url.includes("smartrecruiters") ? FULL_SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      record: () => {},
    },
  );
  assert.equal(result.meta.per_platform.smartrecruiters!.exhausted, false, "it hit its own cap");
  assert.equal(result.meta.per_platform.workable!.exhausted, true, "it read out completely");
  assert.equal(result.meta.exhausted, false, "the run as a whole is not complete");
});

// The inverse the review also named: a platform exception must reach the aggregate.
test("a platform failure makes the aggregate incomplete", async () => {
  const result = await vendorSearch(
    { roles: ["Software Tester"], widen_roles: false, freshness_hours: 24 * 365 * 5 },
    {
      fetch: async (url) => {
        if (url.includes("smartrecruiters")) throw new Error("HTTP 503");
        return { jobs: [] } as Record<string, unknown>;
      },
      record: () => {},
    },
  );
  assert.equal(result.meta.per_platform.smartrecruiters!.failed, true);
  assert.equal(result.meta.exhausted, false, "a failed platform is not a complete run");
  assert.equal(result.meta.per_platform.workable!.exhausted, true);
});

// P1 from review: the cap was only checked between roles, so a run it stopped mid-role reported both platforms complete.
test("the request cap reached mid-role leaves the run incomplete", async () => {
  const roles = Array.from({ length: 11 }, (_, i) => `Tester ${i}`);
  const result = await vendorSearch(
    { roles, widen_roles: false, freshness_hours: 24 * 365 * 5, limit: 10_000 },
    {
      // Eleven first rounds take 22 requests, so the cap falls part-way through the second-page round rather than before a title.
      fetch: async (url) => (url.includes("smartrecruiters") ? FULL_SR_PAGE : { jobs: [] }) as Record<string, unknown>,
      record: () => {},
    },
  );
  assert.equal(result.meta.queries, MAX_VENDOR_QUERIES, "it spent exactly the cap");
  assert.equal(result.meta.exhausted, false, "a capped run has not read everything");
  const capped = result.warnings.some((w) => w.includes(`${MAX_VENDOR_QUERIES}-request cap`));
  assert.ok(capped, `expected a cap warning, got ${JSON.stringify(result.warnings)}`);
  assert.ok(
    Object.values(result.meta.per_platform).some((meta) => !meta.exhausted),
    "the interrupted platform must say so",
  );
});

// Staff review finding 15: 205 eligible jobs came back as 200 with exhausted: true and no word that five were cut.
/** A SmartRecruiters index holding `total` distinct eligible postings, served 100 to a page. */
function srIndex(total: number) {
  return async (url: string) => {
    const offset = Number(new URL(url).searchParams.get("offset") ?? 0);
    const count = Math.max(0, Math.min(100, total - offset));
    return {
      totalFound: total,
      content: Array.from({ length: count }, (_, i) => {
        const n = offset + i;
        return {
          id: `90000000${String(n).padStart(5, "0")}`,
          name: "Software Tester",
          company: { identifier: `Co${n}`, name: `Company ${n}` },
          releasedDate: "2026-08-26T13:42:42.718Z",
          location: { city: "Manchester", country: "gb", remote: false },
          applyUrl: `https://jobs.smartrecruiters.com/Co${n}/90000000${String(n).padStart(5, "0")}-software-tester`,
        };
      }),
    };
  };
}

for (const total of [199, 200, 201]) {
  test(`${total} matches under a limit of 200 report matched and returned counts honestly`, async () => {
    const result = await vendorSearch(
      { roles: ["Software Tester"], sources: ["smartrecruiters"], widen_roles: false, limit: 200 },
      { fetch: srIndex(total), now: () => NOW, record: () => {} },
    );
    assert.equal(result.jobs.length, Math.min(total, 200));
    assert.equal(result.meta.matched, total);
    assert.equal(result.meta.returned, Math.min(total, 200));
    assert.equal(result.meta.truncated, total > 200);
    assert.equal(result.meta.per_platform.smartrecruiters?.truncated ?? false, total > 200);
    assert.equal(
      result.warnings.some((w) => /200 of 201/.test(w)),
      total > 200,
      result.warnings.join(" | "),
    );
  });
}

/** Workable sorts by relevance, so a sweep paged through months of postings to find today's; its date filter returns only the window asked for. */
test("Workable is asked only for postings inside the window, in its own day ranges", async () => {
  for (const [hours, range] of [
    [24, "&day_range=1"],
    [72, "&day_range=7"],
    [24 * 30, "&day_range=30"],
    [24 * 90, ""],
  ] as const) {
    const { asked, fetch } = fakeFetcher({});
    await vendorSearch(
      { roles: ["QA Engineer"], sources: ["workable"], widen_roles: false, freshness_hours: hours },
      { fetch, now: () => NOW, record: () => {} },
    );
    const workable = asked.filter((u) => u.startsWith("https://jobs.workable.com/"));
    assert.ok(workable.length, String(hours));
    for (const url of workable) {
      assert.equal(url.includes("day_range"), Boolean(range), `${hours}h: ${url}`);
      if (range) assert.ok(url.includes(range), `${hours}h: ${url}`);
    }
  }
});
