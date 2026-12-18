import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { expandBoards } from "../src/core/expandBoards.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { urlOf } from "./helpers/urlOf.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review dd277d0 findings 4, 5, 6 and 10: JOIN page failures, partial boards through a sweep, Rippling keyword matches and why a sweep stopped. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = new Date(Date.now() - 3_600_000).toISOString();

const joinPage = (items: object[], pageCount = 1) =>
  `<script type="application/json" id="island-page-data">${JSON.stringify({
    pageData: { jobs: { items, pagination: { pageCount } } },
  })}</script>`;

function joinBoard(later: (page: number) => Response | Promise<Response>, pageCount = 3) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const page = Number(/\?page=(\d+)/.exec(url)?.[1] ?? 1);
    if (page === 1)
      return new Response(joinPage([{ idParam: "1-qa", title: "QA Engineer", createdAt: NOW }], pageCount));
    return later(page);
  }) as typeof fetch;
}

// Finding 4: a later page's failure keeps the earlier pages.

for (const status of [429, 503]) {
  test(`a JOIN page answering HTTP ${status} after its retries keeps the first page's jobs`, async () => {
    joinBoard(() => new Response("busy", { status, headers: { "retry-after": "0" } }));
    const result = await expandBoards({ boards: [{ source: "join", token: `later-${status}` }], max_age_ms: 0 });
    assert.equal(result.jobs.length, 1, JSON.stringify(result.warnings));
    assert.ok(result.warnings.some((w) => w.includes(`later-${status}`) && /in part/.test(w)));
  });
}

test("a JOIN page that fails at the transport keeps the first page's jobs", async () => {
  joinBoard(() => {
    throw new TypeError("fetch failed");
  });
  const result = await expandBoards({ boards: [{ source: "join", token: "later-socket" }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1, JSON.stringify(result.warnings));
  assert.deepEqual(
    result.meta.boards_partial?.map((b) => b.token),
    ["later-socket"],
  );
});

test("an empty JOIN page before the stated last page is a partial read", async () => {
  joinBoard(() => new Response(joinPage([], 3)), 3);
  const result = await expandBoards({ boards: [{ source: "join", token: "early-empty" }], max_age_ms: 0 });
  assert.equal(result.jobs.length, 1);
  assert.ok(
    result.warnings.some((w) => w.includes("early-empty") && /empty/.test(w)),
    JSON.stringify(result.warnings),
  );
});

test("one malformed JOIN date costs that posting its date, not the board", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/companies/bad-date/")) return new Response("<html></html>");
    return new Response(
      joinPage([
        { idParam: "1-qa", title: "QA Engineer", createdAt: NOW },
        { idParam: "2-qa", title: "QA Lead", createdAt: "not a date" },
      ]),
    );
  }) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "join", token: "bad-date" }], max_age_ms: 0 });
  assert.equal(result.meta.boards[0]?.reachable, true, JSON.stringify(result.warnings));
  assert.ok(result.jobs.some((j) => j.apply_url.endsWith("/1-qa")));
});

// Finding 5: a partial board makes the catalog leg capped, which is what the report's coverage note reads.

test("a sweep that read a board only in part marks its catalog leg capped and counts it", async () => {
  const catalog: CatalogRow[] = [{ source: "join", token: "half", name: "Half", country: "", industry: "" }];
  const legs = new Map<string, { state?: string; detail?: string }>();
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["join"], exhaustive: true },
    {
      catalog,
      expand: async () => ({
        jobs: [],
        warnings: [],
        boards: [{ source: "join", token: "half", reachable: true }],
        partial: [{ source: "join", token: "half", reason: "page 2 of 3 came back empty" }],
      }),
    },
  );
  await runner({
    onJob: () => {},
    onProgress: () => {},
    onLeg: (id, _label, update) => legs.set(id, { ...legs.get(id), ...update }),
    signal: undefined,
  });
  assert.equal(legs.get("catalog")?.state, "capped");
  assert.match(legs.get("catalog")?.detail ?? "", /read only in part/);
});

// Finding 6: Rippling spends its date budget on keyword matches as well as title matches.

test("a Rippling listing matched only by keyword is dated under a strict date policy", async () => {
  const details: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("api.rippling.com"))
      return Response.json([{ uuid: "p", name: "Python Developer", url: "https://ats.rippling.com/kw/jobs/p" }]);
    details.push(url);
    return new Response(`<script>{"createdOn":"${NOW}"}</script>`);
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "rippling", token: "kw-only" }],
    roles: ["QA Engineer"],
    keywords: ["Python"],
    widen_roles: false,
    include_undated: false,
    max_age_ms: 0,
  });
  assert.equal(details.length, 1);
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Python Developer"],
  );
});

test("an excluded posting with no readable date is not counted as lost to the date limit", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("api.rippling.com"))
      return Response.json(
        Array.from({ length: 41 }, (_, i) => ({
          uuid: `u${i}`,
          name: i === 40 ? "QA Engineer Contract" : "QA Engineer",
          url: `https://ats.rippling.com/ex/jobs/u${i}`,
        })),
      );
    return new Response(`<script>{"createdOn":"${NOW}"}</script>`);
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "rippling", token: "excluded" }],
    roles: ["QA Engineer"],
    exclude: ["contract"],
    widen_roles: false,
    include_undated: false,
    max_age_ms: 0,
  });
  assert.ok(
    !result.warnings.some((w) => /left out because include_undated is false/.test(w)),
    JSON.stringify(result.warnings),
  );
});

// Finding 10: a sweep that read its whole slice is exhausted, whatever made it stop.

// The salary pass after a sweep reads each kept posting's page, which these fixtures answer with nothing.
const noPay = () => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
};

const job = (token: string): Job => ({
  id: token,
  company: token,
  title: "QA Engineer",
  source: "greenhouse",
  location: "Remote",
  remote: true,
  apply_url: `https://job-boards.greenhouse.io/${token}/jobs/1`,
  posted_at: NOW,
  freshness_confidence: "high",
  salary: null,
  snippet: "",
});

test("a budgeted sweep that met its target on the last page reports the slice as read", async () => {
  noPay();
  const catalog: CatalogRow[] = [{ source: "greenhouse", token: "only", name: "Only", country: "", industry: "" }];
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 1 }, catalog, {
    expand: async ({ boards }) => ({
      jobs: boards.map((b) => job(b.token)),
      warnings: [],
      boards: boards.map((b) => ({ ...b, reachable: true })),
    }),
  });
  assert.equal(result.meta.exhausted, true);
  assert.ok(!result.warnings.some((w) => /budget ran out/.test(w)), JSON.stringify(result.warnings));
});

test("a budgeted sweep that stopped early for enough jobs says so, not that time ran out", async () => {
  noPay();
  const catalog: CatalogRow[] = Array.from({ length: 120 }, (_, i) => ({
    source: "greenhouse" as const,
    token: `b${i}`,
    name: `B${i}`,
    country: "",
    industry: "",
  }));
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 1 }, catalog, {
    expand: async ({ boards }) => ({
      jobs: boards.map((b) => job(b.token)),
      warnings: [],
      boards: boards.map((b) => ({ ...b, reachable: true })),
    }),
  });
  assert.equal(result.meta.exhausted, false);
  assert.equal(result.meta.stopped_by, "enough");
  assert.ok(!result.warnings.some((w) => /budget ran out/.test(w)), JSON.stringify(result.warnings));
});

test("a budgeted sweep whose clock ran out still says so", async () => {
  const catalog: CatalogRow[] = Array.from({ length: 120 }, (_, i) => ({
    source: "greenhouse" as const,
    token: `t${i}`,
    name: `T${i}`,
    country: "",
    industry: "",
  }));
  let clock = 0;
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 50, budget_ms: 1000 }, catalog, {
    now: () => clock,
    expand: async () => {
      clock += 2000;
      return { jobs: [], warnings: [] };
    },
  });
  assert.equal(result.meta.stopped_by, "budget");
  assert.ok(
    result.warnings.some((w) => /budget ran out/.test(w)),
    JSON.stringify(result.warnings),
  );
});
