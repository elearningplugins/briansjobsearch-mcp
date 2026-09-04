import { enrich } from "../enrich/index.js";
import { log } from "../log.js";
import { createProviderAsync, type SearchProvider } from "../providers/index.js";
import { dedupe } from "./dedupe.js";
import { filterFreshness } from "./freshness.js";
import { RateLimitedError, mapLimit } from "./http.js";
import { pacerFor } from "./pacer.js";
import { filterLive } from "./liveness.js";
import { jobId, normalizeRoles } from "./normalize.js";
import { extractSalary } from "../enrich/salary.js";
import { buildQueries, resolveSources } from "./queries.js";
import { expandBoards } from "./expandBoards.js";
import { catalogSweep } from "./catalogSweep.js";
import { searchRolesForFullSweep } from "./planSearchRun.js";
import { startFullSweep } from "./sweepRunner.js";
import type { SweepHandle } from "./sweepJobs.js";
import { VENDOR_BUDGET_MS, vendorSearch } from "./vendorSearch.js";
import { wellfoundLeg, WELLFOUND_DIRECT } from "./wellfoundLeg.js";
import { selectRoutes } from "./routeRegistry.js";
import { getSource, sourceForUrl } from "./sources.js";
import type { FindJobsInput, FindJobsResult, Job, RawHit } from "./types.js";
import { classifyWorkplace } from "./location.js";

export const MAX_LIMIT = 50;
/**
 * Challenges tolerated before a search that has produced nothing is abandoned.
 *
 * Measured in #7: a scraped provider blocked every one of fifteen queries, and
 * the pacer's five cool-offs turned that into a twenty-eight minute run that
 * returned five irrelevant jobs. Two is enough to tell a blocked provider from
 * one bad query.
 */
const FAIL_FAST_CHALLENGES = 2;
const DEFAULT_LIMIT = 25;
/**
 * Enrichment and liveness both fetch pages, so the candidate pool is capped.
 * Raise it (BJS_MAX_CANDIDATES) when measuring coverage, where truncating the
 * pool silently caps recall.
 */
const MAX_CANDIDATES = (() => {
  const configured = Number(process.env.BJS_MAX_CANDIDATES);
  return Number.isFinite(configured) && configured > 0 ? configured : 120;
})();

export interface FindJobsDeps {
  provider?: SearchProvider;
  now?: number;
  /** Skip the network liveness pass. Only for tests. */
  skipLiveness?: boolean;
  /** Stand in for the catalog sweep. Only for tests. */
  sweep?: typeof catalogSweep;
  /** Stand in for the cross-company vendor index. Only for tests. */
  vendorSearch?: typeof vendorSearch;
  /** Stand in for the Wellfound role-page leg. Only for tests. */
  wellfound?: typeof wellfoundLeg;
  /** Stand in for full-sweep kickoff. Only for tests. */
  startFullSweep?: (input: FindJobsInput) => SweepHandle;
}

export function looksLikeJobPosting(url: string): boolean {
  // Board roots and blog posts leak into site: searches; a posting has a deeper path.
  try {
    const parsed = new URL(url);
    if (/\.(pdf|png|jpe?g|zip|xml)$/i.test(parsed.pathname)) return false;
    if (/\/(blog|news|press|about|login|privacy|terms)(\/|$)/i.test(parsed.pathname)) return false;
    // Greenhouse and Lever embeds carry the posting id in the query string.
    if (parsed.searchParams.has("gh_jid") || parsed.searchParams.has("jobId")) return true;
    return parsed.pathname.split("/").filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

/**
 * A hit must actually live on the platform its query targeted.
 *
 * Some engines quietly ignore a `site:` operator and answer with whatever they
 * feel like — a Bing query for `site:greenhouse.io` came back with Spanish
 * health news. Without this guard those become `source: "web"` postings and
 * pollute the results. Mirrors the `expectedDomain` check in the Brian's Job
 * Search extension's search-parser. Sources with no fixed domains (the generic
 * careers-page sweeps) have nothing to check against, so they pass.
 */
export function matchesTargetSource(url: string, sourceSlug: string): boolean {
  const source = getSource(sourceSlug);
  if (!source || source.domains.length === 0) return true;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return source.domains.some((domain) => {
      const d = domain.split("/")[0];
      return host === d || host.endsWith(`.${d}`);
    });
  } catch {
    return false;
  }
}

function excluded(job: Job, terms: string[]): boolean {
  if (!terms.length) return false;
  const haystack = `${job.title} ${job.company} ${job.snippet}`.toLowerCase();
  return terms.some((term) => term.trim() && haystack.includes(term.toLowerCase().trim()));
}

function rank(a: Job, b: Job): number {
  const confidence = { high: 2, medium: 1, low: 0 } as const;
  const byConfidence = confidence[b.freshness_confidence] - confidence[a.freshness_confidence];
  if (byConfidence !== 0) return byConfidence;
  const at = a.posted_at ? Date.parse(a.posted_at) : 0;
  const bt = b.posted_at ? Date.parse(b.posted_at) : 0;
  return bt - at;
}

/**
 * The whole pipeline: discovery -> enrichment -> dedupe -> freshness -> liveness.
 * Degrades rather than throwing; every loss of coverage lands in `warnings`.
 */
export async function findJobs(
  input: FindJobsInput,
  deps: FindJobsDeps = {},
): Promise<FindJobsResult> {
  // A provider we created is ours to shut down; one passed in belongs to the caller.
  const provider = deps.provider ?? (await createProviderAsync());
  try {
    return await runPipeline(input, provider, deps);
  } finally {
    if (!deps.provider) provider.close?.();
  }
}

async function runPipeline(
  input: FindJobsInput,
  provider: SearchProvider,
  deps: FindJobsDeps,
): Promise<FindJobsResult> {
  const started = Date.now();
  const now = deps.now ?? Date.now();
  const warnings: string[] = [];

  const freshnessHours = input.freshness_hours ?? 24;
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const roles = normalizeRoles(input.roles);
  /** Opt-in on find_jobs; plan_search turns this on by default. */
  const fullSweepRequested = input.full_sweep === true;

  if (!roles.length) {
    return emptyResult(provider.name, [], warnings.concat("No roles were provided."), started);
  }

  let sweepMeta: FindJobsResult["meta"]["sweep"];
  let backgroundSweepRunning = false;
  if (fullSweepRequested) {
    const start = deps.startFullSweep ?? startFullSweep;
    const handle = start({ ...input, roles });
    if (handle.status === "rejected") {
      warnings.push(handle.rejection_reason ?? "Could not start a catalog sweep.");
    } else {
      backgroundSweepRunning = true;
      sweepMeta = { id: handle.id, status: handle.status };
      warnings.push(
        `Full catalog sweep ${handle.id} is running in the background. Poll sweep_results for index and catalog jobs; this run skips the 12s catalog sample.`,
      );
    }
  }

  const searchRoles = fullSweepRequested ? searchRolesForFullSweep(roles) : roles;

  const sources = resolveSources(input.sources);
  if (input.sources?.length && sources.length !== input.sources.length) {
    const known = new Set(sources.map((s) => s.slug));
    const unknown = input.sources.filter((s) => !known.has(s));
    warnings.push(`Ignored unknown sources: ${unknown.join(", ")}. Call list_sources for valid slugs.`);
  }
  if (!sources.length) {
    return emptyResult(provider.name, [], warnings.concat("No valid sources to search."), started);
  }

  // --- discovery -----------------------------------------------------------
  const queries = buildQueries({ ...input, roles: searchRoles, sources: sources.map((s) => s.slug) });
  let rateLimited = 0;
  // Nothing found yet means nothing to lose by stopping.
  let producedSomething = false;
  const failedSources = new Set<string>();

  const searchConcurrency = provider.concurrency ?? 4;
  const pacer = pacerFor(provider.minIntervalMs);
  let abandoned = false;

  const hitBatches = await mapLimit(queries, searchConcurrency, async (query) => {
    // Once the engine has made up its mind, more queries only dig the hole deeper.
    if (abandoned) return [] as RawHit[];
    try {
      await pacer.wait();
      const hits = await provider.search(query);
      if (hits.length) producedSomething = true;
      return hits;
    } catch (error) {
      if (error instanceof RateLimitedError) {
        rateLimited++;
        // A provider that has blocked the first few queries and produced
        // nothing has made up its mind. Waiting out five cool-offs to prove it
        // costs twenty-five minutes and returns the same nothing, long after
        // the host that asked has given up. Stop now and say why.
        if (!producedSomething && rateLimited >= FAIL_FAST_CHALLENGES) {
          abandoned = true;
          return [] as RawHit[];
        }
        if (!(await pacer.challenged())) abandoned = true;
      } else {
        log.warn("search failed", { source: query.source, error: String(error) });
      }
      failedSources.add(query.source);
      return [] as RawHit[];
    }
  });

  if (abandoned) {
    warnings.push(
      `Stopped searching: ${provider.name} rate-limited or challenged the first ${rateLimited} ` +
        `quer${rateLimited === 1 ? "y" : "ies"} and returned nothing. This is what a scraped search engine does to a ` +
        `sweep, and waiting it out takes tens of minutes for the same result. ` +
        `Set BRAVE_API_KEY (free tier, and the provider this tool prefers) or SERPER_API_KEY to search reliably; ` +
        `until then the catalog and the cross-company platform indexes are the routes that do not depend on a search engine.`,
    );
  }

  // Anything the provider needed a human for belongs in the run's warnings.
  warnings.push(...(provider.drainNotices?.() ?? []));

  const rawHits = hitBatches
    .flat()
    .filter((hit) => looksLikeJobPosting(hit.url) && matchesTargetSource(hit.url, hit.source));
  log.info("discovery complete", { queries: queries.length, hits: rawHits.length });

  if (rateLimited > 0 && !abandoned) {
    warnings.push(
      `The ${provider.name} search provider rate-limited or challenged ${rateLimited} of ${queries.length} queries; ` +
        `coverage for this run is incomplete. Set BRAVE_API_KEY or SERPER_API_KEY for a provider that will answer.`,
    );
  }
  if (failedSources.size) {
    warnings.push(`Sources with no usable results this run: ${[...failedSources].sort().join(", ")}.`);
  }
  // --- cross-company indexes ------------------------------------------------
  // SmartRecruiters and Workable are the only two platforms that run a public
  // index across every company on them, so one request each answers for all of
  // them, with the platform's own timestamps. Measured in #12 (npm run
  // bench:order, ten trials): running this before the catalog took a run from
  // 126 jobs to 178 and the first job from 4.0s to 2.2s, and every trial found
  // something instead of nine in ten. deep_sweep has done this from the start;
  // find_jobs is the route for hosts with no search of their own, so it is the
  // one that least deserves to be missing it.
  //
  // Skipped only when the caller has narrowed to platforms these two are not
  // among; an index that cannot answer for the platforms asked about is two
  // wasted requests and, worse, results from a platform nobody asked for.
  // Skipped too under use_catalog: false, which is documented as reproducing a
  // search-only run — an index read is not search, however cheap it is.
  const vendorPlatforms = ["smartrecruiters", "workable"];
  const vendorAsked =
    !backgroundSweepRunning &&
    input.use_catalog !== false &&
    (!input.sources?.length || sources.some((s) => vendorPlatforms.includes(s.slug)));
  let vendorJobs: Job[] = [];
  let vendorMetaOut: FindJobsResult["meta"]["vendor"];
  if (vendorAsked) {
    try {
      const vendor = await (deps.vendorSearch ?? vendorSearch)({
        roles,
        freshness_hours: freshnessHours,
        exclude: input.exclude,
        remote: input.remote,
        // Widened, as vendor_search's own default is. Measured against a live
        // index while writing this: roles: ["QA Engineer"] unwidened returned
        // 0 jobs in 2.3s, because the index keyword-searches descriptions and
        // the titles it comes back with say "Quality Assurance Engineer". The
        // same call widened returned 45 in 6.3s. Bounded by MAX_VENDOR_QUERIES
        // either way, so the cost of widening is seconds, not unboundedness.
        widen_roles: true,
        // On a clock, for the same reason the sweep is: the request cap bounds
        // how many requests this makes, not how long they take, and a leg that
        // overruns the host's deadline returns nothing at all.
        budget_ms: input.vendor_budget_ms ?? VENDOR_BUDGET_MS,
        limit: Math.max(limit * 2, 50),
      });
      // The index answers for both platforms at once, so a caller who named
      // only one of them still has to be given only that one.
      vendorJobs = input.sources?.length
        ? vendor.jobs.filter((job) => sources.some((s) => s.slug === job.source))
        : vendor.jobs;
      warnings.push(...vendor.warnings);
      vendorMetaOut = { ...vendor.meta, jobs_found: vendorJobs.length };
      log.info("vendor index complete", { queries: vendor.meta.queries, found: vendorJobs.length });
    } catch (error) {
      // Two of the platforms going quiet should cost this run those two
      // platforms, not the run.
      warnings.push(
        `The cross-company platform indexes (SmartRecruiters, Workable) failed, so this run did not see them: ${String(error)}`,
      );
    }
  }

  // --- Wellfound role pages -------------------------------------------------
  // Additive to the site:wellfound.com query above, which is exactly the query
  // that missed a live posting fourteen hours old. Wellfound has no per-company
  // board API and answers 403 to anything but a browser on its company pages,
  // so board expansion has nothing to grip and this is the only way in.
  //
  // Selected through the registry, so naming "wellfound" in `sources` enables
  // this and the web query together, and leaving it out disables both.
  let wellfoundJobs: Job[] = [];
  let wellfoundMetaOut: FindJobsResult["meta"]["wellfound"];
  const wellfoundAsked =
    !backgroundSweepRunning &&
    roles.length > 0 &&
    selectRoutes(input.sources).routes.some((route) => route.id === "wellfound-roles");
  if (wellfoundAsked) {
    // wellfoundLeg never throws: a leg that fails comes back as a warning.
    const found = await (deps.wellfound ?? wellfoundLeg)({
      roles,
      location: input.location,
      freshness_hours: freshnessHours,
      exclude: input.exclude,
      // Bounded, because this runs inside a host's request deadline. The sweep
      // runs the same leg unbounded; see WELLFOUND_DIRECT.
      ...WELLFOUND_DIRECT,
    });
    wellfoundJobs = found.jobs;
    warnings.push(...found.warnings);
    wellfoundMetaOut = {
      pages_read: found.meta.pages.length,
      urls_found: found.meta.urls_found,
      jobs_found: found.meta.jobs,
      rate_limited: found.meta.rate_limited,
      elapsed_ms: found.meta.elapsed_ms,
    };
  }

  // --- catalog sweep --------------------------------------------------------
  // The half of the run that does not depend on ranking at all. Search reveals
  // a board only when that board has an indexed posting matching the query,
  // which a posting published today never has — so a board nobody has linked to
  // is invisible, and so is everything on it. The catalog names tokens outright.
  //
  // Bounded by a clock, because this runs inside a host's request deadline and
  // an overrun returns nothing at all.
  let catalogJobs: Job[] = [];
  let catalogMetaOut: FindJobsResult["meta"]["catalog"];
  if (!backgroundSweepRunning && input.use_catalog !== false && input.expand_boards !== false) {
    try {
      const swept = await (deps.sweep ?? catalogSweep)({
        roles,
        sources: input.sources,
        country: input.catalog_country,
        industry: input.catalog_industry,
        freshness_hours: freshnessHours,
        exclude: input.exclude,
        remote: input.remote,
        role_breadth: input.role_breadth,
        limit,
        budget_ms: input.catalog_budget_ms,
      });
      catalogJobs = swept.jobs;
      warnings.push(...swept.warnings);
      catalogMetaOut = { ...swept.meta, jobs_found: swept.jobs.length };
    } catch (error) {
      // Search already produced results; a failed sweep degrades the run.
      warnings.push(`The catalog sweep failed, so this run saw only what search revealed: ${String(error)}`);
    }
  }

  if (!rawHits.length && !catalogJobs.length && !vendorJobs.length && !wellfoundJobs.length) {
    return emptyResult(provider.name, sources.map((s) => s.slug), warnings.concat("No postings matched this search."), started);
  }

  // --- enrichment ----------------------------------------------------------
  // Dedupe on URL before enriching so we do not fetch the same posting twice.
  const uniqueHits = [...new Map(rawHits.map((hit) => [hit.url, hit])).values()].slice(0, MAX_CANDIDATES);
  if (rawHits.length > MAX_CANDIDATES) {
    warnings.push(`Examined the first ${MAX_CANDIDATES} of ${rawHits.length} candidates.`);
  }

  const enriched = await mapLimit(uniqueHits, 6, async (hit) => {
    const fields = await enrich(hit);
    const job: Job = {
      id: jobId(fields.apply_url),
      title: fields.title,
      company: fields.company,
      location: fields.location,
      remote: fields.remote ?? /remote/i.test(`${fields.location} ${fields.title} ${fields.snippet}`),
      workplace: classifyWorkplace(null, `${fields.location} ${fields.title}`),
      posted_at: fields.posted_at,
      freshness_confidence: fields.freshness_confidence,
      source: fields.source || sourceForUrl(fields.apply_url),
      apply_url: fields.apply_url,
      snippet: fields.snippet,
      // The enricher reads the whole page; the snippet is 400 characters and
      // almost never reaches the pay, which is usually stated at the foot.
      salary: fields.salary ?? extractSalary(fields.snippet) ?? null,
    };
    return { job, closed: Boolean(fields.closed) };
  });

  const openJobs = enriched.filter((entry) => !entry.closed && entry.job.title).map((entry) => entry.job);

  // --- board expansion ------------------------------------------------------
  // Without this step nothing published today can ever be returned, however many
  // queries ran. Search engines rank on accumulated links, so a posting hours
  // old is invisible to them — but the company that published it ranks fine, and
  // Greenhouse, Lever and Ashby each serve a whole board, with authoritative
  // timestamps, in one request. So every hit is worth reading as a pointer to a
  // board, including the stale ones that are useless as jobs.
  //
  // This belongs here rather than in the caller's hands: a run that skips it
  // still returns jobs and still looks successful, which is exactly what makes
  // the omission so easy to miss.
  let boardJobs: Job[] = [];
  const expandableUrls = [...new Set([...uniqueHits.map((h) => h.url), ...openJobs.map((j) => j.apply_url)])];
  if (input.expand_boards !== false && expandableUrls.length) {
    try {
      const expanded = await expandBoards({
        urls: expandableUrls,
        freshness_hours: freshnessHours,
        // Raw, not widened: expand_boards widens for itself, and widening an
        // already-widened list is not idempotent. A second pass carries "QA
        // Engineer" all the way to "Software Engineer", and the run fills with
        // postings nobody asked for.
        roles,
        exclude: input.exclude,
        remote: input.remote,
        limit: Math.max(limit * 2, 50),
      });
      boardJobs = expanded.jobs;
      log.info("expanded boards during find", {
        boards: expanded.meta.boards_expanded,
        seen: expanded.meta.postings_seen,
        found: boardJobs.length,
      });
    } catch (error) {
      // Discovery already produced results; losing the expansion should degrade
      // the run, not fail it — but say so, because the run is now blind to
      // anything posted today.
      warnings.push(
        "Board expansion failed, so this run cannot include postings published in the last day or so: " +
          String(error),
      );
    }
  }

  // --- dedupe / freshness / liveness --------------------------------------
  // Board records carry an authoritative timestamp, so dedupe's authority rules
  // keep them over the search-derived copy of the same posting.
  const deduped = dedupe([...openJobs, ...boardJobs, ...vendorJobs, ...catalogJobs, ...wellfoundJobs]).filter((job) => !excluded(job, input.exclude ?? []));
  const fresh = filterFreshness(deduped, freshnessHours, now);

  if (fresh.unknown.length) {
    warnings.push(
      `${fresh.unknown.length} posting(s) carry no trustworthy timestamp; they are returned with ` +
        `posted_at: null and freshness_confidence: "low" so you can judge them yourself.`,
    );
  }

  const ranked = [...fresh.kept].sort(rank).slice(0, limit * 2);
  const liveness = deps.skipLiveness
    ? { live: ranked, dead: [] as Array<{ job: Job; reason: string }> }
    : await filterLive(ranked);

  if (liveness.dead.length) {
    log.info("dropped dead postings", liveness.dead.map((d) => `${d.job.apply_url} (${d.reason})`));
    warnings.push(`Dropped ${liveness.dead.length} posting(s) whose apply link no longer resolves to a live posting.`);
  }

  const jobs = liveness.live.slice(0, limit);
  if (!jobs.length) warnings.push("No live postings matched this search in the requested window.");

  return {
    jobs,
    warnings,
    meta: {
      queried_sources: sources.map((s) => s.slug),
      provider: provider.name,
      counts: {
        raw_hits: rawHits.length,
        after_dedupe: deduped.length,
        after_freshness: fresh.kept.length,
        after_liveness: liveness.live.length,
        returned: jobs.length,
      },
      vendor: vendorMetaOut,
      wellfound: wellfoundMetaOut,
      catalog: catalogMetaOut,
      sweep: sweepMeta,
      elapsed_ms: Date.now() - started,
    },
  };
}

function emptyResult(
  provider: string,
  queried: string[],
  warnings: string[],
  started: number,
): FindJobsResult {
  return {
    jobs: [],
    warnings,
    meta: {
      queried_sources: queried,
      provider,
      counts: { raw_hits: 0, after_dedupe: 0, after_freshness: 0, after_liveness: 0, returned: 0 },
      elapsed_ms: Date.now() - started,
    },
  };
}
