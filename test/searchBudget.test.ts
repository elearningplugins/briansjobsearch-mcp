import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { findJobs } from "../src/core/findJobs.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { normalizeRoles } from "../src/core/normalize.js";
import { queryRoles, widenRoles } from "../src/core/roleSynonyms.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { discoverWellfound } from "../src/core/wellfound.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { urlOf } from "./helpers/urlOf.js";

/** Whether a smarter search can find fewer jobs: request caps, starvation and duplicate floods, all on mocked responses. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const TODAY = new Date().toISOString().slice(0, 10);
const OLD = new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10);
const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();

interface Listing {
  id: string;
  title: string;
  fresh: boolean;
}

/** 40 expired QA Testers, 40 expired QA Managers and 40 expired QA Analysts, then one fresh remote QA Engineer last. */
function haystack(): Listing[] {
  const stale = (title: string, prefix: string) =>
    Array.from({ length: 40 }, (_, i) => ({ id: `${prefix}${i}`, title: `${title} ${i}`, fresh: false }));
  return [
    ...stale("QA Tester", "t"),
    ...stale("QA Manager", "m"),
    ...stale("QA Analyst", "a"),
    { id: "needle", title: "QA Engineer (Remote)", fresh: true },
  ];
}

/** A mocked board on one platform: its listing request and one detail request per posting, with the detail reads counted. */
interface Platform {
  source: string;
  token: string;
  serve(listings: Listing[], url: URL, details: string[]): Response | null;
}

const byId = (listings: Listing[], id: string | undefined) => listings.find((l) => l.id === id);

const PLATFORMS: Platform[] = [
  {
    source: "bamboohr",
    token: "acme",
    serve(listings, url, details) {
      if (url.hostname !== "acme.bamboohr.com") return null;
      if (url.pathname.endsWith("/list"))
        return Response.json({ result: listings.map((l) => ({ id: l.id, jobOpeningName: l.title })) });
      const listing = byId(listings, url.pathname.split("/").at(-2));
      if (!listing) return null;
      details.push(listing.id);
      return Response.json({ result: { jobOpening: { datePosted: listing.fresh ? TODAY : OLD } } });
    },
  },
  {
    source: "rippling",
    token: "acme",
    serve(listings, url, details) {
      if (url.hostname === "api.rippling.com")
        return Response.json(
          listings.map((l) => ({ uuid: l.id, name: l.title, url: `https://ats.rippling.com/acme/jobs/${l.id}` })),
        );
      if (url.hostname !== "ats.rippling.com") return null;
      const listing = byId(listings, url.pathname.split("/").at(-1));
      if (!listing) return null;
      details.push(listing.id);
      // An hour ago rather than a fixed hour today, which is still ahead of the clock early in the UTC day.
      return new Response(`<script>{"createdOn":"${listing.fresh ? HOUR_AGO : `${OLD}T09:00:00Z`}"}</script>`);
    },
  },
  {
    source: "pinpoint",
    token: "acme",
    serve(listings, url, details) {
      if (url.hostname !== "acme.pinpointhq.com") return null;
      if (url.pathname === "/postings.json")
        return Response.json({
          data: listings.map((l) => ({ title: l.title, url: `https://acme.pinpointhq.com/postings/${l.id}` })),
        });
      const listing = byId(listings, url.pathname.split("/").at(-1));
      if (!listing) return null;
      details.push(listing.id);
      const ld = { "@type": "JobPosting", title: listing.title, datePosted: listing.fresh ? TODAY : OLD };
      return new Response(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
    },
  },
  {
    source: "zoho",
    token: "acme",
    serve(listings, url, details) {
      if (url.hostname !== "acme.zohorecruit.com") return null;
      if (url.pathname === "/jobs/Careers") {
        const rows = listings.map((l) => ({ Posting_Title: l.title, id: l.id, Publish: true, Remote_Job: true }));
        return new Response(`<input value="${JSON.stringify(rows).replace(/"/g, "&#34;")}" id="jobs">`);
      }
      const listing = listings.find((l) => url.pathname.includes(`/${l.id}`));
      if (!listing) return null;
      details.push(listing.id);
      return new Response(`Date_Opened\\x22:\\x22${(listing.fresh ? TODAY : OLD).split("-").join("\\-")}\\x22,`);
    },
  },
];

function stub(platform: Platform, listings: Listing[]): string[] {
  const details: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(urlOf(input));
    return platform.serve(listings, url, details) ?? new Response("not found", { status: 404 });
  }) as typeof fetch;
  return details;
}

for (const platform of PLATFORMS) {
  test(`${platform.source}: a fresh exact match behind 120 stale widened matches survives the detail cap`, async () => {
    const details = stub(platform, haystack());
    const result = await expandBoards({
      boards: [{ source: platform.source as never, token: platform.token }],
      roles: ["QA Engineer"],
      freshness_hours: 48,
    });
    assert.ok(details.includes("needle"), `${details.length} detail reads without the exact posting`);
    assert.ok(details.length <= 40, `${details.length} detail reads`);
    assert.ok(
      result.jobs.some((job) => job.title === "QA Engineer (Remote)"),
      `jobs: ${result.jobs.map((j) => j.title).join(", ")}; warnings: ${result.warnings.join(" | ")}`,
    );
  });

  test(`${platform.source}: the exact match is read at 39, 40 and 41 lower-priority matches ahead of it`, async () => {
    for (const ahead of [39, 40, 41]) {
      resetBoardCache();
      const listings = [
        ...Array.from({ length: ahead }, (_, i) => ({ id: `t${i}`, title: `QA Tester ${i}`, fresh: false })),
        { id: "needle", title: "QA Engineer", fresh: true },
      ];
      const details = stub(platform, listings);
      await expandBoards({
        boards: [{ source: platform.source as never, token: platform.token }],
        roles: ["QA Engineer"],
        freshness_hours: 48,
      });
      assert.ok(details.includes("needle"), `${ahead} ahead: ${details.length} reads without the exact posting`);
      assert.ok(details.length <= 40, `${ahead} ahead: ${details.length} reads`);
    }
  });

  test(`${platform.source}: a title the caller wrote is read before 40 core titles, first or last on the board`, async () => {
    const cases: Array<[string, string, string]> = [
      ["QA Tester", "QA Tester", "QA Engineer"],
      ["QA Lead", "QA Lead", "QA Engineer"],
      ["QA Architect", "QA Architect", "QA Engineer"],
      ["QA Engineer", "QA Engineer", "QA Engineering Manager"],
    ];
    for (const [role, exact, crowd] of cases) {
      for (const needleFirst of [true, false]) {
        resetBoardCache();
        const stale = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `${crowd} ${i}`, fresh: false }));
        const needle = { id: "needle", title: exact, fresh: true };
        const details = stub(platform, needleFirst ? [needle, ...stale] : [...stale, needle]);
        const result = await expandBoards({
          boards: [{ source: platform.source as never, token: platform.token }],
          roles: [role],
          freshness_hours: 48,
        });
        const where = `${role} behind 40 ${crowd}, needle ${needleFirst ? "first" : "last"}`;
        assert.ok(details.includes("needle"), `${where}: ${details.length} reads without it`);
        assert.ok(
          result.jobs.some((job) => job.title === exact && job.posted_at),
          `${where}: ${result.jobs.map((j) => j.title).join(", ")}`,
        );
      }
    }
  });

  test(`${platform.source}: a cached read for one title does not hide another title's exact match`, async () => {
    resetBoardCache();
    const listings = [
      ...Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `QA Engineer ${i}`, fresh: false })),
      { id: "needle", title: "SDET", fresh: true },
    ];
    stub(platform, listings);
    const board = { source: platform.source as never, token: platform.token };
    const day = 86_400_000;
    await expandBoards({ boards: [board], roles: ["QA Engineer"], freshness_hours: 48, max_age_ms: day });
    const details = stub(platform, listings);
    const result = await expandBoards({ boards: [board], roles: ["SDET"], freshness_hours: 48, max_age_ms: day });
    assert.ok(
      result.jobs.some((job) => job.title === "SDET" && job.posted_at),
      `SDET, dated, after a cached QA Engineer read: ${details.length} reads, ${result.jobs.map((j) => j.title).join(", ")}`,
    );
  });
}

test("a catalog sweep that widens for itself still reads the caller's own title first, as find_jobs runs it", async () => {
  const bamboo = PLATFORMS.find((platform) => platform.source === "bamboohr")!;
  const details = stub(bamboo, haystack());
  const result = await catalogSweep({ roles: ["QA Engineer"], widen_roles: true, freshness_hours: 48 }, [
    { source: "bamboohr", token: "acme" } as never,
  ]);
  assert.ok(details.includes("needle"), `${details.length} detail reads without the exact posting`);
  assert.ok(
    result.jobs.some((job) => job.title === "QA Engineer (Remote)" && job.posted_at),
    result.jobs.map((j) => j.title).join(", "),
  );
});

test("Wellfound hands on the exact match within its 12 verify slots at 11, 12 and 13 looser matches ahead", async () => {
  for (const ahead of [11, 12, 13]) {
    const loose = Array.from({ length: ahead }, (_, i) => `/jobs/${i + 1}-qa-operations-coordinator-${i}`);
    const html = [...loose, "/jobs/999-qa-engineer"].map((path) => `<a href="${path}">x</a>`).join("");
    const discovery = await discoverWellfound({
      roles: ["QA Engineer"],
      max_pages: 1,
      fetchPage: async () => new Response(html),
    });
    assert.ok(
      discovery.urls.slice(0, 12).some((url) => url.endsWith("/jobs/999-qa-engineer")),
      `${ahead} ahead: ${discovery.urls.slice(0, 12).join(", ")}`,
    );
  }
});

test("Wellfound hands on the exact match within its 12 verify slots behind 12 recruiters for the same field", async () => {
  const recruiters = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-engineering-recruiter-${i}`);
  const html = [...recruiters, "/jobs/999-qa-engineer"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 1,
    fetchPage: async () => new Response(html),
  });
  assert.ok(
    discovery.urls.slice(0, 12).some((url) => url.endsWith("/jobs/999-qa-engineer")),
    discovery.urls.slice(0, 12).join(", "),
  );
});

test("Wellfound reads a field-word slug after the literal ones, not instead of them", async () => {
  const fieldWord = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-engineering-analyst-${i}`);
  const html = [...fieldWord, "/jobs/999-qa-engineer"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 1,
    fetchPage: async () => new Response(html),
  });
  assert.ok(discovery.urls[0]?.endsWith("/jobs/999-qa-engineer"), discovery.urls.slice(0, 3).join(", "));
});

test("Wellfound keeps a job on a recruiting product ahead of looser matches", async () => {
  const loose = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-operations-coordinator-${i}`);
  const html = [...loose, "/jobs/999-qa-engineer-recruiting-tools"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 1,
    fetchPage: async () => new Response(html),
  });
  assert.ok(
    discovery.urls.slice(0, 12).some((url) => url.endsWith("/jobs/999-qa-engineer-recruiting-tools")),
    discovery.urls.slice(0, 12).join(", "),
  );
});

/** The vendor-search terms a run sent, per platform. */
async function vendorQueries(input: Parameters<typeof vendorSearch>[0], reply?: (url: URL) => unknown) {
  const sent: Record<string, string[]> = { smartrecruiters: [], workable: [] };
  const result = await vendorSearch(input, {
    fetch: async (raw: string) => {
      const url = new URL(raw);
      const platform = url.hostname.includes("smartrecruiters") ? "smartrecruiters" : "workable";
      const term = url.searchParams.get("keyword") ?? url.searchParams.get("query") ?? "";
      if (!sent[platform]!.includes(term)) sent[platform]!.push(term);
      return (reply?.(url) ?? { content: [], jobs: [] }) as never;
    },
    now: () => Date.now(),
    record: () => {},
  });
  return { sent, result };
}

test("vendor search spends 23, 24 and 25 requests on the caller's own title first", async () => {
  for (const cap of [23, 24, 25]) {
    const { sent, result } = await vendorQueries({ roles: ["QA Engineer"], freshness_hours: 24, max_queries: cap });
    for (const platform of ["smartrecruiters", "workable"])
      assert.equal(sent[platform]![0], "QA Engineer", `${cap}: ${platform} began with ${sent[platform]![0]}`);
    const total = sent.smartrecruiters!.length + sent.workable!.length;
    assert.ok(total <= cap, `${cap}: ${total} queries`);
    // Twelve core titles on two platforms is 24 requests, so the default cap covers an ordinary QA search exactly.
    assert.equal(result.meta.exhausted, cap >= 24, `${cap}: exhausted ${result.meta.exhausted}`);
  }
});

test("an ordinary QA Engineer search sends no more vendor queries than main did", async () => {
  const { sent } = await vendorQueries({ roles: ["QA Engineer"], freshness_hours: 24 });
  assert.equal(sent.smartrecruiters!.length, 12);
  assert.equal(sent.workable!.length, 12);
});

test("a flood of duplicate postings cannot stop vendor search before the unique ones", async () => {
  const stamp = new Date().toISOString();
  const posting = (id: string, name: string, company = "acme") => ({
    name,
    applyUrl: `https://jobs.smartrecruiters.com/${company}/${id}`,
    releasedDate: stamp,
    company: { identifier: company, name: company },
    location: { remote: true },
  });
  const flood = Array.from({ length: 100 }, (_, i) => posting(`dup-${i}`, `QA Manager ${i}`));
  const unique = Array.from({ length: 10 }, (_, i) => posting(`uniq-${i}`, `QA Engineer ${i}`, `company${i}`));
  const { result } = await vendorQueries(
    { roles: ["QA Engineer", "QA Manager"], freshness_hours: 24, max_queries: 80, limit: 0 },
    (url) => {
      if (!url.hostname.includes("smartrecruiters")) return { jobs: [] };
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (offset === 0) return { content: flood };
      if (offset === 100 && url.searchParams.get("keyword") === "QA Engineer") return { content: unique };
      return { content: [] };
    },
  );
  const found = new Set(result.jobs.map((job) => job.company));
  for (let i = 0; i < 10; i++) assert.ok(found.has(`company${i}`), `company${i}'s QA Engineer missing`);
});

test("the same ten postings under every title cannot end vendor search at the default limit", async () => {
  const stamp = new Date().toISOString();
  const job = (id: string, title: string, company: string) => ({
    url: `https://apply.workable.com/${company}/j/${id}/`,
    title,
    state: "published",
    created: stamp,
    company: { title: company },
    workplace: "remote",
  });
  const repeated = Array.from({ length: 10 }, (_, i) => job(`M${i}`, "QA Manager", `manager${i}`));
  const sdets = Array.from({ length: 20 }, (_, i) => job(`S${i}`, "SDET", `sdet${i}`));
  const { result } = await vendorQueries(
    { roles: ["QA Engineer"], freshness_hours: 24, sources: ["workable"] },
    (url) => {
      if (url.searchParams.get("pageToken") === "SDET-2") return { jobs: sdets };
      const term = url.searchParams.get("query") ?? "";
      return { jobs: repeated, nextPageToken: `${term}-2` };
    },
  );
  const sdetCount = result.jobs.filter((j) => j.title === "SDET").length;
  assert.equal(sdetCount, 20, `${result.jobs.length} jobs, ${sdetCount} SDET; ${result.warnings.join(" | ")}`);
});

test("sweeps share a run only when they would send and match the same thing", () => {
  // A fresh store per pair, since only two sweeps run at once.
  let store = new InMemorySweepStore({ startBurst: 20 });
  const never = (() => new Promise<never>(() => {})) as never;
  const start = (roles: string[], extra: Record<string, unknown> = {}) =>
    store.start(
      {
        roles: searchRolesForFullSweep(normalizeRoles(roles)),
        asked_roles: normalizeRoles(roles),
        ...extra,
      } as never,
      never,
    ).id;
  const cases: Array<[string, () => [string, string], boolean]> = [
    ["QA Engineer vs QA Tester", () => [start(["QA Engineer"]), start(["QA Tester"])], false],
    ["QA Engineer vs SDET", () => [start(["QA Engineer"]), start(["SDET"])], false],
    ["QA Engineer vs qa engineer", () => [start(["QA Engineer"]), start(["qa engineer"])], true],
    ["QA Engineer vs padded", () => [start(["QA Engineer"]), start(["  QA Engineer  "])], true],
    ["role order", () => [start(["QA Engineer", "SDET"]), start(["SDET", "QA Engineer"])], true],
    [
      "near vs broad",
      () => [start(["Data Engineer"], { role_breadth: "near" }), start(["Data Engineer"], { role_breadth: "broad" })],
      false,
    ],
    [
      "remote vs onsite",
      () => [start(["Product Designer"], { remote: true }), start(["Product Designer"], { remote: false })],
      false,
    ],
  ];
  for (const [name, run, shared] of cases) {
    store = new InMemorySweepStore({ startBurst: 20 });
    const [a, b] = run();
    assert.ok(a && b, `${name}: a sweep was rejected`);
    assert.equal(a === b, shared, name);
  }
});

test("keyword-only titles cannot take a capped board's reads from the title the caller wrote", async () => {
  for (const platform of PLATFORMS) {
    resetBoardCache();
    const listings = [
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `k${i}`,
        title: `Marketing Automation Specialist ${i}`,
        fresh: false,
      })),
      { id: "needle", title: "QA Engineer (Remote)", fresh: true },
    ];
    const details = stub(platform, listings);
    const result = await expandBoards({
      boards: [{ source: platform.source as never, token: platform.token }],
      roles: ["QA Engineer"],
      keywords: ["Automation"],
      remote: true,
      freshness_hours: 48,
    });
    assert.ok(details.includes("needle"), `${platform.source}: ${details.length} reads without the exact posting`);
    assert.ok(
      result.jobs.some((job) => job.title === "QA Engineer (Remote)" && job.posted_at),
      `${platform.source}: ${result.jobs.map((j) => j.title).join(", ")}`,
    );
  }
});

test("vendor search keeps an exact title over newer widened matches when the limit cuts", async () => {
  const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const job = (id: string, title: string, created: string) => ({
    url: `https://apply.workable.com/co${id}/j/${id}/`,
    title,
    state: "published",
    created,
    company: { title: `co${id}` },
    workplace: "remote",
  });
  const testers = Array.from({ length: 50 }, (_, i) => job(`T${i}`, "QA Tester", at(1)));
  const engineer = job("E1", "QA Engineer", at(3));
  const { result } = await vendorQueries(
    { roles: ["QA Engineer"], freshness_hours: 24, sources: ["workable"], limit: 25 },
    (url) => (url.searchParams.get("query") === "QA Engineer" ? { jobs: [...testers, engineer] } : { jobs: [] }),
  );
  assert.equal(result.jobs.length, 25);
  assert.ok(
    result.jobs.some((j) => j.title === "QA Engineer"),
    result.jobs.map((j) => j.title).join(", "),
  );
});

test("a budgeted catalog sweep counts one company's requisitions once before deciding it has enough", async () => {
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const boards = Array.from({ length: 75 }, (_, i) => ({ source: "greenhouse", token: `co${i}` }));
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(urlOf(input));
    const token = url.pathname.split("/")[3] ?? "";
    const index = Number(token.slice(2));
    const titled = (title: string, n: number) =>
      Array.from({ length: n }, (_, j) => ({
        id: index * 100 + j,
        title,
        absolute_url: `https://job-boards.greenhouse.io/${token}/jobs/${index * 100 + j}`,
        location: { name: "Remote" },
        first_published: hourAgo,
      }));
    const jobs = index === 0 ? titled("QA Tester", 25) : index >= 50 ? titled("QA Engineer", 1) : [];
    return Response.json({ jobs });
  }) as typeof fetch;
  const result = await catalogSweep(
    { roles: ["QA Engineer"], widen_roles: true, freshness_hours: 48 },
    boards as never,
  );
  const exact = result.jobs.filter((job) => job.title === "QA Engineer").length;
  assert.ok(exact >= 20, `${exact} QA Engineers; ${result.warnings.join(" | ")}`);
});

test("Wellfound keeps a lead's own word when ranking exact titles, so coordinators do not take the QA Lead's slot", async () => {
  const loose = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-operations-coordinator-${i}`);
  const html = [...loose, "/jobs/999-qa-lead"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["QA Lead"],
    max_pages: 1,
    fetchPage: async () => new Response(html),
  });
  assert.ok(
    discovery.urls.slice(0, 12).some((url) => url.endsWith("/jobs/999-qa-lead")),
    discovery.urls.slice(0, 12).join(", "),
  );
});

test("a board's result limit keeps the exact title over newer widened matches, distinct or same-label", async () => {
  for (const sameLabel of [false, true]) {
    resetBoardCache();
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const posting = (id: number, title: string, published: string) => ({
      id,
      title,
      absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
      location: { name: "Remote" },
      first_published: published,
    });
    const testers = Array.from({ length: 50 }, (_, i) =>
      posting(i + 1, sameLabel ? "QA Tester" : `QA Tester ${i}`, at(1)),
    );
    const jobs = [...testers, posting(999, "QA Engineer", at(2))];
    globalThis.fetch = (async () => Response.json({ jobs })) as typeof fetch;
    const result = await expandBoards({
      boards: [{ source: "greenhouse", token: "acme" }],
      roles: ["QA Engineer"],
      freshness_hours: 48,
      limit: 50,
      group_requisitions: false,
    });
    assert.ok(
      result.jobs.some((job) => job.title === "QA Engineer"),
      `${sameLabel ? "same-label" : "distinct"}: ${result.jobs.length} jobs without the QA Engineer`,
    );
  }
});

test("find_jobs keeps an in-country vendor posting when exact titles abroad would fill the index limit", async () => {
  const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const job = (id: string, title: string, created: string, city: string, region: string, country: string) => ({
    url: `https://apply.workable.com/co${id}/j/${id}/`,
    title,
    state: "published",
    created,
    company: { title: `co${id}` },
    location: { city, subregion: region, countryName: country },
    workplace: "on_site",
  });
  const abroad = Array.from({ length: 200 }, (_, i) =>
    job(`U${i}`, "QA Engineer", at(3), "Austin", "Texas", "United States"),
  );
  const home = job("C1", "SDET", at(1), "Toronto", "Ontario", "Canada");
  const result = await findJobs(
    { roles: ["QA Engineer"], location: "Canada", sources: ["workable"], expand_boards: false },
    {
      provider: { name: "stub", search: async () => [] },
      skipLiveness: true,
      wellfound: (async () => ({ jobs: [], warnings: [] })) as never,
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
      })) as never,
      vendorSearch: ((input: Parameters<typeof vendorSearch>[0]) =>
        vendorSearch(input, {
          fetch: async (raw: string) =>
            (new URL(raw).searchParams.get("query") === "QA Engineer"
              ? { jobs: [...abroad, home] }
              : { jobs: [] }) as never,
          now: () => Date.now(),
          record: () => {},
        })) as never,
    },
  );
  assert.ok(
    result.jobs.some((j) => j.title === "SDET"),
    `${result.jobs.length} jobs: ${result.jobs
      .map((j) => `${j.title} (${j.location})`)
      .slice(0, 5)
      .join(", ")}; ${result.warnings.join(" | ")}`,
  );
});

/** A Workable posting with a stated place, for the country tests below. */
function placedWorkable(id: string, title: string, hoursAgo: number, city: string, region: string, country: string) {
  return {
    url: `https://apply.workable.com/co${id}/j/${id}/`,
    title,
    state: "published",
    created: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    company: { title: `co${id}` },
    location: { city, subregion: region, countryName: country },
    workplace: "on_site",
  };
}

const US_QA = (n: number) =>
  Array.from({ length: n }, (_, i) => placedWorkable(`U${i}`, "QA Engineer", 3, "Austin", "Texas", "United States"));
const CANADIAN_SDET = placedWorkable("C1", "SDET", 1, "Toronto", "Ontario", "Canada");

test("a background sweep's index leg keeps an in-country posting when exact titles abroad would fill its limit", async () => {
  const published: string[] = [];
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], location: "Canada", sources: ["workable"], widen_roles: true },
    {
      sweep: (async () => ({ jobs: [], warnings: [], meta: { boards_read: 0, slice_total: 0 } })) as never,
      vendorSearch: ((input: Parameters<typeof vendorSearch>[0]) =>
        vendorSearch(input, {
          fetch: async (raw: string) =>
            (new URL(raw).searchParams.get("query") === "QA Engineer"
              ? { jobs: [...US_QA(250), CANADIAN_SDET] }
              : { jobs: [] }) as never,
          now: () => Date.now(),
          record: () => {},
        })) as never,
    },
  );
  await runner({ onJob: (job) => published.push(`${job.title} (${job.location})`), onProgress: () => {} });
  assert.ok(
    published.some((line) => line.startsWith("SDET")),
    `${published.length} published: ${published.slice(0, 3).join(", ")}`,
  );
});

test("vendor paging does not stop on postings abroad that the place filter will drop", async () => {
  const { result } = await vendorQueries(
    { roles: ["QA Engineer"], location: "Canada", freshness_hours: 24, sources: ["workable"], limit: 25 },
    (url) => {
      if (url.searchParams.get("location")) return { jobs: [] };
      if (url.searchParams.get("pageToken") === "SDET-2") return { jobs: [CANADIAN_SDET] };
      const term = url.searchParams.get("query") ?? "";
      if (term === "QA Engineer") return { jobs: US_QA(60) };
      return term === "SDET" ? { jobs: [], nextPageToken: "SDET-2" } : { jobs: [] };
    },
  );
  assert.ok(
    result.jobs.some((j) => j.title === "SDET"),
    `${result.jobs.length} jobs; ${result.warnings.join(" | ")}`,
  );
});

/** A Greenhouse board of US QA Engineers and one newer Canadian SDET. */
function boardAbroad(usCount: number): void {
  const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const posting = (id: number, title: string, place: string, hours: number) => ({
    id,
    title,
    absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    location: { name: place },
    first_published: at(hours),
  });
  const jobs = [
    ...Array.from({ length: usCount }, (_, i) => posting(i + 1, "QA Engineer", "Austin, Texas, United States", 3)),
    posting(9999, "SDET", "Toronto, Ontario, Canada", 1),
  ];
  globalThis.fetch = (async () => Response.json({ jobs })) as typeof fetch;
}

test("find_jobs' catalog leg keeps an in-country posting when a board's exact titles abroad would fill its limit", async () => {
  boardAbroad(450);
  const result = await findJobs(
    { roles: ["QA Engineer"], location: "Canada", sources: ["greenhouse"] },
    {
      provider: { name: "stub", search: async () => [] },
      skipLiveness: true,
      wellfound: (async () => ({ jobs: [], warnings: [] })) as never,
      sweep: ((input: Parameters<typeof catalogSweep>[0]) =>
        catalogSweep(input, [{ source: "greenhouse", token: "acme" } as never])) as never,
    },
  );
  assert.ok(
    result.jobs.some((j) => j.title === "SDET"),
    `${result.jobs.length} jobs; ${result.warnings.join(" | ")}`,
  );
});

test("find_jobs keeps an in-country posting on a board its searches found when exact titles abroad would fill the limit", async () => {
  boardAbroad(250);
  const result = await findJobs(
    { roles: ["QA Engineer"], location: "Canada", sources: ["greenhouse"], use_catalog: false },
    {
      provider: {
        name: "stub",
        search: async () => [
          {
            url: "https://job-boards.greenhouse.io/acme/jobs/1",
            title: "QA Engineer",
            snippet: "",
            source: "greenhouse",
          },
        ],
      },
      skipLiveness: true,
      wellfound: (async () => ({ jobs: [], warnings: [] })) as never,
    },
  );
  assert.ok(
    result.jobs.some((j) => j.title === "SDET"),
    `${result.jobs.length} jobs; ${result.warnings.join(" | ")}`,
  );
});

test("Wellfound ranks a posting with the seniority asked for ahead of the same title without it", async () => {
  const plain = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-engineer-${i}`);
  const html = [...plain, "/jobs/999-senior-qa-engineer"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["Senior QA Engineer"],
    max_pages: 1,
    fetchPage: async () => new Response(html),
  });
  assert.ok(discovery.urls[0]?.endsWith("/jobs/999-senior-qa-engineer"), discovery.urls.slice(0, 3).join(", "));
});

test("a second family's core titles are queried before the first family's leadership titles", async () => {
  const asked = ["SRE Lead", "Data Engineer"];
  const queried = queryRoles(widenRoles(asked, "broad"), asked);
  for (const core of ["Data Scientist", "Analytics Engineer", "Machine Learning Engineer"])
    assert.ok(queried.indexOf(core) < queried.indexOf("Head of SRE"), queried.join(", "));

  const { result } = await vendorQueries({ roles: asked, freshness_hours: 24, sources: ["workable"] }, (url) =>
    url.searchParams.get("query") === "Analytics Engineer"
      ? { jobs: [placedWorkable("A1", "Analytics Engineer", 1, "Remote", "", "")] }
      : { jobs: [] },
  );
  assert.ok(
    result.jobs.some((j) => j.title === "Analytics Engineer"),
    `${result.jobs.length} jobs; ${result.warnings.join(" | ")}`,
  );

  const read: string[] = [];
  await discoverWellfound({
    roles: asked,
    fetchPage: async (url) => {
      read.push(url);
      return new Response("");
    },
  });
  assert.ok(
    read.some((url) => url.endsWith("/role/r/analytics-engineer")),
    read.join(", "),
  );
});
