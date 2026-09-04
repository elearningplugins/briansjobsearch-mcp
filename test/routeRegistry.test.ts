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
} from "../src/core/routeRegistry.js";
import { SOURCES, DEFAULT_SOURCES } from "../src/core/sources.js";
import { VENDOR_INDEX_PLATFORMS, vendorPlatformsForSources } from "../src/core/vendorSearch.js";


/**
 * The routes a token *names*, ignoring the cross-cutting ones.
 *
 * The catalog sweep and board expansion run alongside whatever was named —
 * `sources: ["greenhouse"]` means read Greenhouse through search, through its
 * catalogued boards, and by expanding what turns up — so they are not what
 * these assertions are about.
 */
const named = (sources?: string[]) =>
  selectRoutes(sources).routes.filter((r) => !r.cross_cutting).map((r) => r.id).sort();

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

// The point of the registry: a route that is off by default has to say why,
// out loud, rather than being quietly missing from "everything".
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

// nvoids, builtin and glassdoor were silently absent from DEFAULT_SOURCES with
// nothing anywhere saying so. #72 asks that their treatment be explicit.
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

// The split this registry exists to remove: sources: ["wellfound"] used to
// select the web domain and leave the /role/ crawl out.
test("sources: ['wellfound'] selects both Wellfound routes", () => {
  const ids = named(["wellfound"]);
  assert.deepEqual(ids, ["wellfound", "wellfound-roles"]);
  assert.deepEqual(routesForSelector("wellfound").map((r) => r.id).sort(), ids);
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

// Coverage the registry must not lose: the non-web machinery that used to be
// reachable only by knowing it was there.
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

test("every route's selector is an accepted sources token", () => {
  for (const route of ROUTES) {
    assert.ok(ROUTE_SELECTORS.includes(route.selector), `${route.selector} is accepted`);
    assert.ok(routesForSelector(route.selector).includes(route), `${route.selector} selects ${route.id}`);
  }
});

// The acceptance criterion that keeps this honest: if the runtime ever selects
// a different set of index platforms than the registry says it will, this fails
// rather than the two drifting apart with only the registry looking right.
test("vendorPlatformsForSources agrees with the registry for every selector", () => {
  const indexIds = (sources?: string[]) =>
    selectRoutes(sources).routes.filter((r) => r.kind === "index").map((r) => r.id).sort();

  assert.deepEqual(
    indexIds(undefined),
    vendorPlatformsForSources(undefined).map((p) => `${p}-index`).sort(),
  );
  for (const token of ROUTE_SELECTORS) {
    assert.deepEqual(
      indexIds([token]),
      vendorPlatformsForSources([token]).map((p) => `${p}-index`).sort(),
      `sources: ["${token}"] selects the same indexes in the registry and at runtime`,
    );
  }
});

// sources: ["greenhouse"] means read Greenhouse — through search, through its
// catalogued boards, and by expanding what turns up. Treating the catalog as a
// selectable platform made that look like a run with no catalog leg.
test("naming a platform still runs the catalog and board expansion", () => {
  const ids = selectRoutes(["greenhouse"]).routes.map((r) => r.id);
  assert.ok(ids.includes("greenhouse"));
  assert.ok(ids.includes("catalog"));
  assert.ok(ids.includes("expand-boards"));
});

test("naming the catalog alone runs the catalog alone", () => {
  const ids = selectRoutes(["catalog"]).routes.map((r) => r.id);
  assert.deepEqual(ids, ["catalog"]);
});

test("the index routes still track the platform filter with cross-cutting routes present", () => {
  const indexes = selectRoutes(["greenhouse"]).routes.filter((r) => r.kind === "index");
  assert.deepEqual(indexes, [], "no cross-company index covers Greenhouse");
});
