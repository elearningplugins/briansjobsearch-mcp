import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { normalizeRoles } from "../src/core/normalize.js";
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
      return new Response(`<script>{"createdOn":"${listing.fresh ? TODAY : OLD}T09:00:00Z"}</script>`);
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
}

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
