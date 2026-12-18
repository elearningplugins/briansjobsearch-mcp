import test from "node:test";
import assert from "node:assert/strict";

import { buildSearchPlan, googleTimeParam } from "../src/core/searchPlan.js";
import { catalogSliceRows } from "../src/core/catalog.js";
import { sweepSlicePreview } from "../src/core/catalogSweep.js";
import { sweepInputFromFindJobs } from "../src/core/sweepRunner.js";

test("the plan reproduces BJS's query shape in site_query", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], sources: ["greenhouse"] });
  assert.equal(plan.searches.length, 1);
  assert.equal(plan.searches[0].site_query, '"Product Manager" site:greenhouse.io remote');
});

test("the domain restriction moves out of the query and into allowed_domains", () => {
  const [search] = buildSearchPlan({ roles: ["Product Manager"], sources: ["greenhouse"] }).searches;
  assert.deepEqual(search.allowed_domains, ["greenhouse.io"]);
  // Enforced as a parameter, so it must not also be matched as text.
  assert.doesNotMatch(search.query, /site:/);
  assert.equal(search.query, '"Product Manager" remote');
});

test("Notion jobs are delegated to web search without requiring a Notion API", () => {
  const [search] = buildSearchPlan({ roles: ["QA Engineer"], sources: ["notion"] }).searches;
  assert.equal(search.query, '"QA Engineer" remote');
  assert.deepEqual(search.allowed_domains, ["notion.site"]);
  assert.equal(search.site_query, '"QA Engineer" site:notion.site remote');
  assert.equal(search.authoritative_timestamp, false);
});

test("a source spanning several domains lists them all", () => {
  const [search] = buildSearchPlan({ roles: ["PM"], sources: ["adp"] }).searches;
  assert.deepEqual(search.allowed_domains, ["workforcenow.adp.com", "myjobs.adp.com"]);
  assert.doesNotMatch(search.query, /site:/);
});

test("wildcard sweeps keep their site: clause, having no domain list to use", () => {
  const [search] = buildSearchPlan({ roles: ["PM"], sources: ["careers-pages"] }).searches;
  assert.equal(search.allowed_domains, undefined);
  assert.match(search.query, /site:careers\.\*/);
});

test("excluding remote drops the literal remote term", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], remote: false, sources: ["greenhouse"] });
  assert.equal(plan.searches[0].site_query, '"Product Manager" site:greenhouse.io');
  assert.equal(plan.searches[0].query, '"Product Manager"');
});

test("Lever keeps its -jobgether reposter exclusion", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"], sources: ["lever"] });
  assert.match(plan.searches[0].site_query, /-jobgether$/);
  assert.match(plan.searches[0].query, /-jobgether$/);
});

test("platforms with an authoritative timestamp are run first", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  assert.equal(plan.searches[0].priority, 1);
  assert.equal(plan.searches[0].authoritative_timestamp, true);
  const priorities = plan.searches.map((s) => s.priority);
  assert.deepEqual(
    priorities,
    [...priorities].sort((a, b) => a - b),
  );
});

test("generic career-page sweeps are run last", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  const careers = plan.searches.find((s) => s.source === "careers-pages");
  assert.equal(careers?.priority, 3);
});

test("aggregators stay out of the default plan", () => {
  const plan = buildSearchPlan({ roles: ["Product Manager"] });
  assert.equal(
    plan.searches.some((s) => s.source === "builtin"),
    false,
  );
});

test("each role fans out across every source", () => {
  const plan = buildSearchPlan({ roles: ["A", "B"], sources: ["greenhouse", "lever"] });
  assert.equal(plan.searches.length, 4);
});

test("the google url carries the matching recency filter", () => {
  const plan = buildSearchPlan({ roles: ["PM"], sources: ["greenhouse"], freshness_hours: 24 });
  assert.match(plan.searches[0].google_url, /tbs=qdr:d$/);
});

test("googleTimeParam matches the site's own mapping", () => {
  assert.equal(googleTimeParam(1), "&tbs=qdr:h");
  assert.equal(googleTimeParam(24), "&tbs=qdr:d");
  assert.equal(googleTimeParam(48), "&tbs=qdr:h48");
  assert.equal(googleTimeParam(72), "&tbs=qdr:h72");
  assert.equal(googleTimeParam(24 * 7), "&tbs=qdr:w");
});

test("the guidance tells the host to prefer the domain filter", () => {
  const plan = buildSearchPlan({ roles: ["PM"] });
  assert.match(plan.guidance.join(" "), /allowed_domains/);
  assert.match(plan.guidance.join(" "), /site_query/);
});

test("the plan tells the host to verify liveness and prefer the employer's ATS", () => {
  const plan = buildSearchPlan({ roles: ["PM"] });
  assert.equal(plan.instructions.verify_still_live, true);
  assert.equal(plan.instructions.prefer_employer_ats_over_repost, true);
  assert.equal(plan.instructions.ignore_aggregators, true);
  assert.match(plan.guidance.join(" "), /no longer accepting applications/i);
});

test("the guidance asks for page_age but only as a reject signal", () => {
  const guidance = buildSearchPlan({ roles: ["PM"] }).guidance.join(" ");
  assert.match(guidance, /page_age/);
  // It understates age, so it must never be presented as the posting date.
  assert.match(guidance, /floor, not a measurement/);
  assert.match(guidance, /never report these ages to the user as the posting date/);
});

test("asking for ages is distinguished from constraining by date", () => {
  const guidance = buildSearchPlan({ roles: ["PM"] }).guidance.join(" ");
  assert.match(guidance, /Never try to \*constrain\* the search by date/);
  assert.match(guidance, /different from asking it to report ages/);
});

// ---------------------------------------------------------------------------
// Catalog-first guidance (#8)
// ---------------------------------------------------------------------------

test("the plan proposes a catalog slice to run alongside the searches", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"] });
  assert.equal(plan.catalog!.tool, "catalog_boards");
  assert.equal(plan.catalog!.filter.limit, 50);
  assert.equal(plan.catalog!.filter.offset, 0);
  // The platforms the catalog actually holds, in the order they are worth
  // reading: the timestamped three first, then Zoho.
  assert.deepEqual(plan.catalog!.filter.sources, ["ashby", "greenhouse", "lever", "zoho"]);
  assert.match(plan.catalog!.why, /no global/i);
  assert.match(plan.catalog!.then, /expand_boards/);
});

test("the proposed slice narrows to the sources the caller asked for", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"], sources: ["ashby", "indeed"] });
  assert.deepEqual(plan.catalog!.filter.sources, ["ashby"], "indeed is not a board the catalog holds");
});

test("a caller asking only for sources the catalog cannot serve gets no catalog step, never an empty source list", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"], sources: ["indeed"] });
  assert.equal(plan.catalog, undefined, "an empty sources array would select every row in the catalog");
});

test("a caller who turned the catalog off gets no catalog step", () => {
  assert.equal(buildSearchPlan({ roles: ["QA Engineer"], use_catalog: false }).catalog, undefined);
});

test("every platform expand_boards reads can be planned from the catalog, Workday included", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"], sources: ["workday", "icims", "smartrecruiters"] });
  assert.ok(plan.catalog?.filter.sources.includes("workday"));
});

test("the plan says the catalog is partial, wherever a caller reads it", () => {
  const plan = buildSearchPlan({ roles: ["QA Engineer"] });
  const text = [plan.catalog!.why, plan.catalog!.then, ...plan.guidance].join(" ");
  assert.match(text, /partial|does not know|incomplete/i);
});

// Staff review finding 9: the catalog step carried only sources, limit and offset, so a nonexistent country still told the caller to read 8,995 Greenhouse rows.
test("a strict catalog filter that matches no board leaves the catalog step out", () => {
  const plan = buildSearchPlan({
    roles: ["QA Engineer"],
    sources: ["greenhouse"],
    catalog_country: "atlantis",
    catalog_include_unclassified: false,
  });
  assert.equal(plan.catalog, undefined);
});

test("the catalog step carries the user's country, industry and inclusion policy", () => {
  const plan = buildSearchPlan({
    roles: ["QA Engineer"],
    sources: ["greenhouse"],
    catalog_country: "united states",
    catalog_industry: "computer software",
    catalog_include_unclassified: false,
  });
  assert.deepEqual(plan.catalog?.filter, {
    sources: ["greenhouse"],
    country: "united states",
    industry: "computer software",
    include_unclassified: false,
    limit: 50,
    offset: 0,
  });
});

test("the manual catalog step selects the same slice as the automatic sweep", () => {
  for (const extra of [
    {},
    { catalog_country: "united states" },
    { catalog_country: "united states", catalog_include_unclassified: false },
  ]) {
    const input = { roles: ["QA Engineer"], sources: ["greenhouse"], ...extra };
    const manual = catalogSliceRows(buildSearchPlan(input).catalog!.filter).length;
    const automatic = sweepSlicePreview(sweepInputFromFindJobs(input)).boards;
    assert.ok(manual > 0, JSON.stringify(extra));
    assert.equal(manual, automatic, JSON.stringify(extra));
  }
});
