import test from "node:test";
import assert from "node:assert/strict";

import {
  ROUTES,
  DEFAULT_ROUTES,
  ROUTE_SELECTORS,
  EVERYTHING_MEANS,
  routeById,
  routesForSelector,
  selectRoutes,
  CADENCE_ONLY_SELECTORS,
  INTERNAL_SELECTORS,
  CALLER_DIRECTED_SELECTORS,
} from "../src/core/routeRegistry.js";
import { SOURCES, DEFAULT_SOURCES } from "../src/core/sources.js";
import { VENDOR_INDEX_PLATFORMS, vendorPlatformsForSources } from "../src/core/vendorSearch.js";
import { urlOf } from "./helpers/urlOf.js";

/** The routes a token *names*, ignoring the cross-cutting ones. */
const named = (sources?: string[]) =>
  selectRoutes(sources)
    .routes.filter((r) => !r.cross_cutting)
    .map((r) => r.id)
    .sort();

test("every route declares an id, a bound and a runner, and ids are unique", () => {
  const ids = new Set<string>();
  for (const route of ROUTES) {
    assert.ok(route.id, "route has an id");
    assert.ok(route.bounds.length > 20, `${route.id} states a real bound`);
    assert.ok(route.runner.includes("."), `${route.id} names a runner`);
    assert.ok(!ids.has(route.id), `${route.id} is declared once`);
    ids.add(route.id);
  }
});

// The point of the registry: a route that is off by default has to say why, out loud, rather than being quietly missing from "everything".
test("a route excluded from the default set states its reason", () => {
  for (const route of ROUTES) {
    if (route.default) {
      assert.equal(route.excluded_reason, undefined, `${route.id} is default, so it needs no reason`);
    } else {
      assert.ok(route.excluded_reason, `${route.id} is off by default and must say why`);
    }
  }
});

test("every web source in SOURCES has a route, and default inclusion matches", () => {
  for (const source of SOURCES) {
    const route = routeById(source.slug);
    assert.ok(route, `${source.slug} has a route`);
    assert.equal(route.kind, "web");
    assert.equal(route.default, DEFAULT_SOURCES.includes(source.slug));
  }
});

// nvoids, builtin and glassdoor were silently absent from DEFAULT_SOURCES with nothing anywhere saying so.
test("the three aggregators are excluded by default and named as aggregators", () => {
  for (const slug of ["nvoids", "builtin", "glassdoor"]) {
    const route = routeById(slug);
    assert.ok(route, `${slug} is registered`);
    assert.equal(route.aggregator, true);
    assert.equal(route.default, false);
    assert.match(route.excluded_reason ?? "", /Aggregator/);
    assert.ok(!DEFAULT_ROUTES.includes(route), `${slug} is not in the default set`);
  }
});

test("naming an aggregator in sources opts it in", () => {
  assert.deepEqual(named(["builtin"]), ["builtin"]);
  assert.equal(selectRoutes(["builtin"]).everything, false);
});

// The split this registry exists to remove: sources: ["wellfound"] used to select the web domain and leave the /role/ crawl out.
test("sources: ['wellfound'] selects both Wellfound routes", () => {
  const ids = named(["wellfound"]);
  assert.deepEqual(ids, ["wellfound", "wellfound-roles"]);
  assert.deepEqual(
    routesForSelector("wellfound")
      .map((r) => r.id)
      .sort(),
    ids,
  );
});

test("an index platform's token selects its web route and its index route", () => {
  for (const platform of VENDOR_INDEX_PLATFORMS) {
    assert.deepEqual(named([platform]), [platform, `${platform}-index`].sort());
  }
});

test("omitting sources means every default route, and that is the documented meaning", () => {
  for (const sources of [undefined, [], ["  "]]) {
    const selected = selectRoutes(sources);
    assert.equal(selected.everything, true, `${JSON.stringify(sources)} means everything`);
    assert.deepEqual(selected.routes, DEFAULT_ROUTES);
  }
  assert.match(EVERYTHING_MEANS, /every default route within its declared bound/);
  assert.match(EVERYTHING_MEANS, /nvoids, builtin, glassdoor/);
});

test("an unrecognised source token is reported rather than silently dropped", () => {
  assert.deepEqual(named(["greenhouse", "not-a-platform"]), ["greenhouse"]);
  assert.deepEqual(selectRoutes(["greenhouse", "not-a-platform"]).unknown, ["not-a-platform"]);
});

test("selectors are matched case- and whitespace-insensitively", () => {
  assert.deepEqual(named([" Greenhouse "]), ["greenhouse"]);
});

// Coverage the registry must not lose: the non-web machinery that used to be reachable only by knowing it was there.
test("the non-web routes are all registered and default-on where they can run unprompted", () => {
  for (const id of ["catalog", "expand-boards", "wellfound-roles", "smartrecruiters-index", "workable-index"]) {
    const route = routeById(id);
    assert.ok(route, `${id} is registered`);
    assert.equal(route.default, true, `${id} runs when sources is omitted`);
  }
  for (const id of ["career-page", "site-scan", "hacker-news", "bluesky"]) {
    const route = routeById(id);
    assert.ok(route, `${id} is registered`);
    assert.equal(route.default, false, `${id} needs to be asked for`);
  }
});

test("every searchable route's selector is an accepted sources token", () => {
  for (const route of ROUTES) {
    const accepted = route.cadence_only
      ? CADENCE_ONLY_SELECTORS
      : route.caller_directed
        ? CALLER_DIRECTED_SELECTORS
        : route.internal
          ? INTERNAL_SELECTORS
          : ROUTE_SELECTORS;
    assert.ok(accepted.includes(route.selector), `${route.selector} is recognised`);
    assert.ok(routesForSelector(route.selector).includes(route), `${route.selector} names ${route.id}`);
  }
  // The two lists are disjoint: a token either selects routes or names a cadence, never both.
  for (const token of CADENCE_ONLY_SELECTORS) assert.ok(!ROUTE_SELECTORS.includes(token));
  for (const token of CALLER_DIRECTED_SELECTORS) assert.ok(!ROUTE_SELECTORS.includes(token));
});

// If the runtime ever selects different index platforms than the registry says, this fails rather than drifting.
test("vendorPlatformsForSources agrees with the registry for every selector", () => {
  const indexIds = (sources?: string[]) =>
    selectRoutes(sources)
      .routes.filter((r) => r.kind === "index")
      .map((r) => r.id)
      .sort();

  assert.deepEqual(
    indexIds(undefined),
    vendorPlatformsForSources(undefined)
      .map((p) => `${p}-index`)
      .sort(),
  );
  for (const token of ROUTE_SELECTORS) {
    assert.deepEqual(
      indexIds([token]),
      vendorPlatformsForSources([token])
        .map((p) => `${p}-index`)
        .sort(),
      `sources: ["${token}"] selects the same indexes in the registry and at runtime`,
    );
  }
});

// sources: ["greenhouse"] means read Greenhouse — through search, through its catalogued boards, and by expanding what turns up.
test("naming a platform still runs the catalog and board expansion", () => {
  const ids = selectRoutes(["greenhouse"]).routes.map((r) => r.id);
  assert.ok(ids.includes("greenhouse"));
  assert.ok(ids.includes("catalog"));
  assert.ok(ids.includes("expand-boards"));
});

// `sources` is a vocabulary of platforms.
test("the internal stages are not sources tokens, and naming one says so", () => {
  for (const id of ["catalog", "expand-boards"]) {
    const route = routeById(id)!;
    assert.equal(route.internal, true, `${id} is a stage, not a platform`);
    assert.ok(!ROUTE_SELECTORS.includes(route.selector), `${id} is not offered as a token`);
  }
  const selected = selectRoutes(["catalog"]);
  assert.deepEqual(selected.internal, ["catalog"]);
  assert.deepEqual(selected.unknown, [], "it is recognised, just not selectable");
  // It still runs — every selected platform goes through it.
  assert.ok(selected.routes.some((r) => r.id === "catalog"));
});

test("find_jobs explains that an internal stage is not a platform", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["greenhouse", "catalog"], full_sweep: false, use_catalog: false },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
    },
  );
  assert.match(result.warnings.join(" "), /run as stages of a search/);
  assert.equal(
    result.warnings.some((w) => /Ignored unknown sources/.test(w)),
    false,
    "a published token is never called unknown",
  );
});

test("the index routes still track the platform filter with cross-cutting routes present", () => {
  const indexes = selectRoutes(["greenhouse"]).routes.filter((r) => r.kind === "index");
  assert.deepEqual(indexes, [], "no cross-company index covers Greenhouse");
});

// P1 from review: the registry said a caller could name these in `sources`, but the sweep never ran a selected discovery route — it refreshed whatever was stale.
test("the refresh routes are cadence-only and cannot be selected by sources", () => {
  for (const id of ["hacker-news", "bluesky"]) {
    const route = routeById(id)!;
    assert.equal(route.cadence_only, true, `${id} is cadence-only`);
    assert.ok(!ROUTE_SELECTORS.includes(route.selector), `${id} is not a sources token`);
  }
  const selected = selectRoutes(["hacker-news"]);
  assert.ok(!selected.routes.some((r) => r.cadence_only), "naming one selects no refresh route");
  assert.deepEqual(selected.cadence_only, ["hacker-news"]);
  assert.deepEqual(selected.unknown, [], "it is recognised, just not selectable");
});

test("a refresh route never appears in the default set either", () => {
  assert.ok(!DEFAULT_ROUTES.some((r) => r.cadence_only));
  assert.ok(!selectRoutes(undefined).routes.some((r) => r.cadence_only));
  assert.match(EVERYTHING_MEANS, /refresh routes are not selectable/);
});

test("find_jobs says a refresh token controls nothing rather than ignoring it", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["greenhouse", "bluesky"], full_sweep: false, use_catalog: false },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
    },
  );
  assert.match(result.warnings.join(" "), /cannot be selected per search/);
});

// P2 from review: selectRoutes trimmed and lowercased while resolveSources and vendorPlatformsForSources matched exactly, so " SmartRecruiters " selected a route that then executed no request and sat pending for the whole run.
test("routing and execution normalize a sources list the same way", async () => {
  const { resolveSources } = await import("../src/core/queries.js");
  const { vendorPlatformsForSources } = await import("../src/core/vendorSearch.js");
  const { normalizeSources } = await import("../src/core/sources.js");

  const messy = [" SmartRecruiters ", "GREENHOUSE", "greenhouse"];
  assert.deepEqual(normalizeSources(messy), ["smartrecruiters", "greenhouse"], "trimmed, lowercased, deduplicated");
  // An empty list means the same as omitting the field; returning [] gave those two equivalent requests different sweep keys.
  assert.equal(normalizeSources([]), undefined, "an empty list canonicalizes to omitted");
  assert.equal(normalizeSources(["  "]), undefined, "so does a list of blanks");

  const selected = selectRoutes(messy).routes.map((r) => r.id);
  assert.ok(selected.includes("smartrecruiters-index"), "routing selects the index");
  assert.deepEqual(vendorPlatformsForSources(messy), ["smartrecruiters"], "and execution runs it");
  assert.deepEqual(
    resolveSources(messy)
      .map((s) => s.slug)
      .sort(),
    ["greenhouse", "smartrecruiters"],
  );
});

test("find_jobs normalizes before routing, so no leg is selected and skipped", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  let asked: string[] | undefined;
  await findJobs(
    { roles: ["QA Engineer"], sources: [" SmartRecruiters "], full_sweep: false },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [],
          unreachable: 0,
          planned: 0,
          read: 0,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 0,
        },
      }),
      sweep: (async () => ({
        jobs: [],
        warnings: [],
        meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
      })) as never,
      vendorSearch: (async (input: { sources?: string[] }) => {
        asked = input.sources;
        return {
          jobs: [],
          boards: [],
          warnings: [],
          meta: { queries: 0, platforms: [], elapsed_ms: 0, exhausted: true, per_platform: {} },
        };
      }) as never,
    },
  );
  assert.deepEqual(asked, ["smartrecruiters"], "execution receives the canonical form");
});

// P1 from review: both were published as selectable `sources` tokens, then rejected at execution as unknown.
test("caller-directed routes are not selectable sources", () => {
  for (const id of ["career-page", "site-scan"]) {
    const route = routeById(id)!;
    assert.equal(route.caller_directed, true, `${id} needs an argument sources cannot carry`);
    assert.ok(!ROUTE_SELECTORS.includes(route.selector), `${id} must not be offered as a sources token`);
  }
  assert.deepEqual(CALLER_DIRECTED_SELECTORS.sort(), ["career-page", "site-scan"]);
});

test("naming a caller-directed route names the tool to call instead", () => {
  const selection = selectRoutes(["career-page"]);
  assert.deepEqual(selection.caller_directed, ["career-page"]);
  assert.deepEqual(selection.unknown, [], "it is recognised, not unknown");
  assert.ok(!selection.routes.some((r) => r.id === "career-page"), "and it does not run");
});

// P2 from review: the sweep was started before sources were classified, so an unrunnable request burned one of the two sweep slots and returned no id to poll.
test("a caller-directed source does not start an orphaned sweep", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  let started = 0;
  const result = await findJobs(
    { roles: ["QA Engineer"], sources: ["career-page"], full_sweep: true },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      startFullSweep: (() => {
        started++;
        return { id: "sweep-1", status: "running" };
      }) as never,
    },
  );
  assert.equal(started, 0, "no sweep slot was spent on a search that cannot run");
  assert.equal(result.meta.sweep, undefined, "and none is advertised");
  assert.ok(result.warnings.some((w) => w.includes("No valid sources")));
  assert.ok(
    result.warnings.some((w) => w.includes("expand_career_page")),
    "the usable tool is named",
  );
});

// P1 from review: blocked liveness checks are deliberately kept as live, so without disclosure find_jobs returned an unchecked apply_url under a contract that promises every one was checked.
test("find_jobs discloses an apply link the host refused to check", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const posted = new Date(Date.now() - 3600_000).toISOString();
  const hit = {
    title: "QA Engineer",
    company: "Acme",
    url: "https://job-boards.greenhouse.io/acme/jobs/999",
    snippet: "A job.",
  };
  const realFetch = globalThis.fetch;
  // 429 on the liveness fetch only: the posting is kept, but it was never confirmed.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api")) {
      return {
        status: 200,
        ok: true,
        url,
        text: async () => "",
        json: async () => ({
          title: "QA Engineer",
          company_name: "Acme",
          absolute_url: hit.url,
          location: { name: "Remote" },
          first_published: posted,
          content: "A job.",
        }),
      } as Response;
    }
    return { status: 429, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
  }) as typeof fetch;

  try {
    const result = await findJobs(
      { roles: ["QA Engineer"], sources: ["greenhouse"] },
      { provider: { name: "stub", search: async () => [hit] } as never },
    );
    assert.equal(result.jobs.length, 1, "a refused check is not a dead posting");
    assert.equal(result.meta.counts.unverified_live, 1, "and the caller can see it structurally");
    assert.ok(
      result.warnings.some((w) => w.includes("could not be liveness-checked")),
      `expected a disclosure, got ${JSON.stringify(result.warnings)}`,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

// P2 from review: the sweep was keyed on what the caller typed, so two requests that execute exactly the same routes started two sweeps instead of coalescing.
test("ignored source tokens do not defeat sweep coalescing", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const started: Array<string[] | undefined> = [];
  const deps = {
    provider: { name: "stub", search: async () => [] } as never,
    skipLiveness: true,
    startFullSweep: ((input: { sources?: string[] }) => {
      started.push(input.sources);
      return { id: `sweep-${started.length}`, status: "running" };
    }) as never,
  };

  await findJobs({ roles: ["QA Engineer"], sources: ["greenhouse"], full_sweep: true }, deps);
  await findJobs({ roles: ["QA Engineer"], sources: ["greenhouse", "career-page"], full_sweep: true }, deps);
  await findJobs({ roles: ["QA Engineer"], sources: ["GreenHouse"], full_sweep: true }, deps);

  assert.deepEqual(started[0], ["greenhouse"]);
  assert.deepEqual(started[1], ["greenhouse"], "the unrunnable token is not part of the sweep's identity");
  assert.deepEqual(started[2], ["greenhouse"], "and neither is its casing");
});

// P1 from review: the leg reads and liveness-checks each posting, so re-checking here was a third request to the one host documented to rate-limit hard.
test("find_jobs does not re-check a posting the Wellfound leg already verified", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const url = "https://wellfound.com/jobs/1-qa";
  const wellfoundJob = {
    id: "wf1",
    title: "QA Engineer",
    company: "Acme",
    location: "Remote",
    remote: true,
    workplace: "remote" as const,
    posted_at: new Date(Date.now() - 3600_000).toISOString(),
    freshness_confidence: "high" as const,
    source: "wellfound",
    apply_url: url,
    snippet: "A job.",
    salary: null,
  };
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(urlOf(input));
    return {
      status: 200,
      ok: true,
      url: urlOf(input),
      text: async () => "Apply now",
      json: async () => ({}),
    } as Response;
  }) as typeof fetch;

  try {
    const result = await findJobs(
      { roles: ["QA Engineer"], sources: ["wellfound"] },
      {
        provider: { name: "stub", search: async () => [] } as never,
        wellfound: async () => ({
          jobs: [wellfoundJob],
          warnings: [],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 1,
            read: 1,
            stopped: null,
            failed: false,
            failure_reason: null,
            rate_limited: false,
            refused: 0,
            requests: 1,
            urls_found: 1,
            urls_verified: 1,
            unverified_live: 0,
            unverified_urls: [],
            jobs: 1,
            elapsed_ms: 0,
          },
        }),
      },
    );
    assert.equal(result.jobs.length, 1, "the leg's posting still reaches the caller");
    assert.equal(
      fetched.filter((u) => u.includes("wellfound.com")).length,
      0,
      `the leg already checked it, got ${JSON.stringify(fetched)}`,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

// P1 from review: enrich() rethrows a refusal, and without a boundary one 403 rejected mapLimit and lost every search, catalog, vendor and Wellfound result in the run.
test("one refused candidate does not lose the rest of the run", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    return { status: 403, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
  }) as typeof fetch;

  try {
    const vendorJob = {
      id: "v1",
      title: "QA Engineer",
      company: "Acme",
      location: "Remote",
      remote: true,
      workplace: "remote" as const,
      posted_at: new Date(Date.now() - 3600_000).toISOString(),
      freshness_confidence: "high" as const,
      source: "smartrecruiters",
      apply_url: "https://jobs.smartrecruiters.com/acme/1",
      snippet: "A job.",
      salary: null,
    };
    const result = await findJobs(
      { roles: ["QA Engineer"], sources: ["greenhouse", "smartrecruiters"], expand_boards: false },
      {
        provider: {
          name: "stub",
          search: async () => [
            { title: "QA Engineer", company: "Acme", url: "https://job-boards.greenhouse.io/acme/jobs/1", snippet: "" },
          ],
        } as never,
        skipLiveness: true,
        vendorSearch: (async () => ({
          jobs: [vendorJob],
          boards: [],
          warnings: [],
          meta: { queries: 1, platforms: ["smartrecruiters"], elapsed_ms: 1, exhausted: true, per_platform: {} },
        })) as never,
      },
    );
    assert.equal(result.jobs.length, 1, "the vendor result survived the refused candidate");
    assert.ok(
      result.warnings.some((w) => w.includes("refused or failed")),
      `the refusal is disclosed, got ${JSON.stringify(result.warnings)}`,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
