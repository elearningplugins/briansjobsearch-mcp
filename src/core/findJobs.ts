import { enrich } from "../enrich/index.js";
import { log } from "../log.js";
import { createProviderAsync, type SearchProvider } from "../providers/index.js";
import { dedupeExact, groupRequisitions } from "./dedupe.js";
import { filterFreshness } from "./freshness.js";
import { currentDeadline, withDeadline } from "./deadline.js";
import { RateLimitedError, BlockedError, TransientError, mapLimit } from "./http.js";
import { pacerFor } from "./pacer.js";
import { searchFit } from "./searchFit.js";
import { filterLive, notPostingWarning } from "./liveness.js";
import { jobId, normalizeRoles } from "./normalize.js";
import { extractSalary } from "../enrich/salary.js";
import { buildQueries, resolveSources } from "./queries.js";
import { expandBoards, titleMatches } from "./expandBoards.js";
import { queryRoles, widenRoles } from "./roleSynonyms.js";
import { catalogSweep } from "./catalogSweep.js";
import { searchRolesForFullSweep } from "./planSearchRun.js";
import { startFullSweep } from "./sweepRunner.js";
import type { SweepHandle } from "./sweepJobs.js";
import { VENDOR_BUDGET_MS, vendorSearch } from "./vendorSearch.js";
import { wellfoundLeg, WELLFOUND_DIRECT } from "./wellfoundLeg.js";
import { selectRoutes, normalizeSources, sourceSelectionWarnings } from "./routeRegistry.js";
import { getSource, sourceForUrl } from "./sources.js";
import type { FindJobsInput, FindJobsResult, Job, RawHit } from "./types.js";
import { classifyWorkplace, remoteForWorkplace } from "./location.js";

export const MAX_LIMIT = 50;
/** Challenges tolerated before a search that has produced nothing is abandoned. */
const FAIL_FAST_CHALLENGES = 2;
const DEFAULT_LIMIT = 25;
/** Enrichment and liveness both fetch pages, so the candidate pool is capped. */
const MAX_CANDIDATES = (() => {
  const configured = Number(process.env.BJS_MAX_CANDIDATES);
  return Number.isFinite(configured) && configured > 0 ? configured : 120;
})();

/** How long web searching may run: MCP clients commonly give up on a call after 60 seconds, and a paced keyless engine would need minutes for the whole list. */
const SEARCH_BUDGET_MS = (() => {
  const configured = Number(process.env.BJS_SEARCH_BUDGET_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 20_000;
})();
/** The whole call's limit, and the share of it kept back from the longest search leg for reading and checking what was found. */
const TOTAL_BUDGET_MS = 45_000;
const FOLLOW_UP_MS = 25_000;
/** The most of the call the index, Wellfound and catalog legs may use, so reading and link checks always get a turn. */
const LEG_SHARE = 0.75;
/** Slack past a leg's own budget, so a leg ends on its own clock and keeps what it found. */
const LEG_GRACE_MS = 3_000;

export interface FindJobsDeps {
  /** The whole call's time limit. Only for tests. */
  totalBudgetMs?: number;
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

/** A hit must actually live on the platform its query targeted. */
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

/** The whole pipeline: discovery -> enrichment -> dedupe -> freshness -> liveness. */
export async function findJobs(input: FindJobsInput, deps: FindJobsDeps = {}): Promise<FindJobsResult> {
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
  const searchBudget = input.search_budget_ms ?? SEARCH_BUDGET_MS;
  // A caller who allows one leg longer has accepted a longer call.
  const longestLeg = Math.max(searchBudget, input.catalog_budget_ms ?? 0, input.vendor_budget_ms ?? 0);
  const totalBudget = deps.totalBudgetMs ?? Math.max(TOTAL_BUDGET_MS, longestLeg + FOLLOW_UP_MS);
  /** Time left for a stage, less what later stages need. */
  const remaining = (reserve = 0) => Math.max(0, started + totalBudget - Date.now() - reserve);

  const freshnessHours = input.freshness_hours ?? 24;
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const roles = normalizeRoles(input.roles);
  /** Opt-in on find_jobs; plan_search turns this on by default. */
  const fullSweepRequested = input.full_sweep === true;

  if (!roles.length) {
    return emptyResult(provider.name, [], warnings.concat("No roles were provided."), started);
  }

  // Normalized once here, so routing and execution can never read different lists.
  const requestedSources = normalizeSources(input.sources);
  input = { ...input, sources: requestedSources };
  const sources = resolveSources(requestedSources);
  const selection = selectRoutes(requestedSources);
  warnings.push(...sourceSelectionWarnings(input.sources, sources, selection));
  if (!sources.length) {
    return emptyResult(provider.name, [], warnings.concat("No valid sources to search."), started);
  }

  // Started only once the sources are known to be runnable, because a sweep begun before the "no valid sources" return held one of two slots for a search that never happened.
  let sweepMeta: FindJobsResult["meta"]["sweep"];
  let backgroundSweepRunning = false;
  if (fullSweepRequested) {
    const start = deps.startFullSweep ?? startFullSweep;
    // The runnable slugs, not what the caller typed: two requests that execute the same routes must reach the same sweep rather than starting one each.
    const handle = start({ ...input, roles, sources: sources.map((source) => source.slug) });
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

  const fit = searchFit({ roles, location: input.location, seniority: input.seniority, keywords: input.keywords });
  // The indexes and the catalog keep the newest matches and know nothing of place or level, so a search naming either reads deeper before ranking.
  const legLimit = Math.max(limit * 2, input.location?.trim() || input.seniority ? 200 : 50);

  // Web queries name only titles worth a search of their own, as the plan's do.
  const searchRoles = fullSweepRequested
    ? queryRoles(searchRolesForFullSweep(roles, input.role_breadth), roles)
    : roles;

  // --- cross-company indexes ------------------------------------------------

  // SmartRecruiters and Workable are the only two platforms that run a public index across every company on them, so one request each answers for all of them, with the platform's own timestamps.
  const vendorPlatforms = ["smartrecruiters", "workable"];
  const vendorAsked =
    !backgroundSweepRunning &&
    input.use_catalog !== false &&
    (!input.sources?.length || sources.some((s) => vendorPlatforms.includes(s.slug)));
  let vendorJobs: Job[] = [];
  let vendorMetaOut: FindJobsResult["meta"]["vendor"];
  async function runVendorLeg(): Promise<string[]> {
    const warnings: string[] = [];
    if (!vendorAsked) return warnings;
    try {
      const vendor = await (deps.vendorSearch ?? vendorSearch)({
        roles,
        freshness_hours: freshnessHours,
        exclude: input.exclude,
        location: input.location,
        remote: input.remote,
        // The selected platforms, not every platform then filtered afterwards: filtering cannot undo the requests made or the boards learned from a platform the caller did not ask for.
        sources: input.sources,
        // Widened, as vendor_search's own default is, and at the caller's breadth.
        widen_roles: true,
        role_breadth: input.role_breadth,
        // On a clock, for the same reason the sweep is: the request cap bounds how many requests this makes, not how long they take, and a leg that overruns the host's deadline returns nothing at all.
        budget_ms: input.vendor_budget_ms ?? VENDOR_BUDGET_MS,
        // Grouped after liveness, below, so a dead requisition cannot hide a live one.
        group_requisitions: false,
        limit: legLimit,
      });
      // The index answers for both platforms at once, so a caller who named only one of them still has to be given only that one.
      vendorJobs = input.sources?.length
        ? vendor.jobs.filter((job) => sources.some((s) => s.slug === job.source))
        : vendor.jobs;
      warnings.push(...vendor.warnings);
      vendorMetaOut = { ...vendor.meta, jobs_found: vendorJobs.length };
      log.info("vendor index complete", { queries: vendor.meta.queries, found: vendorJobs.length });
    } catch (error) {
      // Two of the platforms going quiet should cost this run those two platforms, not the run.
      warnings.push(
        `The cross-company platform indexes (SmartRecruiters, Workable) failed, so this run did not see them: ${String(error)}`,
      );
    }
    return warnings;
  }

  // --- Wellfound role pages -------------------------------------------------
  let wellfoundJobs: Job[] = [];
  // The leg already read and liveness-checked every posting it returns, so checking them again here was a third request to the one host documented to rate-limit hard.
  const wellfoundVerified = new Set<string>();
  let wellfoundUnverified = new Set<string>();
  let wellfoundMetaOut: FindJobsResult["meta"]["wellfound"];
  const wellfoundAsked =
    !backgroundSweepRunning &&
    roles.length > 0 &&
    selectRoutes(input.sources).routes.some((route) => route.id === "wellfound-roles");
  async function runWellfoundLeg(): Promise<string[]> {
    const warnings: string[] = [];
    if (!wellfoundAsked) return warnings;
    // wellfoundLeg never throws: a leg that fails comes back as a warning.
    const found = await (deps.wellfound ?? wellfoundLeg)({
      roles,
      location: input.location,
      freshness_hours: freshnessHours,
      exclude: input.exclude,
      remote: input.remote,
      role_breadth: input.role_breadth,
      // Bounded, because this runs inside a host's request deadline.
      ...WELLFOUND_DIRECT,
    });
    wellfoundJobs = found.jobs;
    for (const job of found.jobs) wellfoundVerified.add(job.apply_url);
    wellfoundUnverified = new Set(found.meta.unverified_urls);
    warnings.push(...found.warnings);
    wellfoundMetaOut = {
      pages_read: found.meta.pages.length,
      urls_found: found.meta.urls_found,
      jobs_found: found.meta.jobs,
      rate_limited: found.meta.rate_limited,
      unverified_live: found.meta.unverified_live,
      requests: found.meta.requests,
      elapsed_ms: found.meta.elapsed_ms,
    };
    return warnings;
  }

  // --- catalog sweep --------------------------------------------------------

  // The half of the run that does not depend on ranking at all.
  let catalogJobs: Job[] = [];
  let catalogMetaOut: FindJobsResult["meta"]["catalog"];
  async function runCatalogLeg(): Promise<string[]> {
    const warnings: string[] = [];
    if (backgroundSweepRunning || input.use_catalog === false || input.expand_boards === false) return warnings;
    try {
      const swept = await (deps.sweep ?? catalogSweep)({
        roles,
        sources: input.sources,
        country: input.catalog_country,
        industry: input.catalog_industry,
        ...(input.catalog_include_unclassified === undefined
          ? {}
          : { include_unclassified: input.catalog_include_unclassified }),
        freshness_hours: freshnessHours,
        exclude: input.exclude,
        location: input.location,
        remote: input.remote,
        // Widened once here, at the caller's breadth, as every other find_jobs leg is; unwidened, a QA search missed SDET on the catalog.
        widen_roles: true,
        role_breadth: input.role_breadth,
        limit: input.location?.trim() ? legLimit : limit,
        budget_ms: input.catalog_budget_ms,
      });
      catalogJobs = swept.jobs;
      warnings.push(...swept.warnings);
      catalogMetaOut = { ...swept.meta, jobs_found: swept.jobs.length };
    } catch (error) {
      // Search already produced results; a failed sweep degrades the run.
      warnings.push(`The catalog sweep failed, so this run saw only what search revealed: ${String(error)}`);
    }
    return warnings;
  }

  // --- discovery -----------------------------------------------------------
  // Every title on the first platform before any title on the next, so a search cut short has covered each role.
  const order = new Map(sources.map((source, at) => [source.slug, at]));
  const queries = buildQueries({ ...input, roles: searchRoles, sources: sources.map((s) => s.slug) }).sort(
    (a, b) => order.get(a.source)! - order.get(b.source)!,
  );
  let searchesNotRun = 0;
  let rateLimited = 0;
  // Nothing found yet means nothing to lose by stopping.
  let producedSomething = false;
  const failedSources = new Set<string>();
  /** Queries that errored or were refused, so an outage is never reported as an empty answer. */
  let failedQueries = 0;

  const searchConcurrency = provider.concurrency ?? 4;
  const pacer = pacerFor(provider.minIntervalMs);
  let abandoned = false;

  const searchEnds = started + Math.min(searchBudget, totalBudget);
  const searchOver = () => Date.now() >= searchEnds;
  const runQuery = async (query: (typeof queries)[number]): Promise<RawHit[]> => {
    // Once the engine has made up its mind, more queries only dig the hole deeper.
    if (abandoned) return [] as RawHit[];
    if (searchOver()) {
      searchesNotRun++;
      return [];
    }
    try {
      await pacer.wait();
      if (abandoned) return [] as RawHit[];
      const hits = await provider.search(query);
      if (hits.length) producedSomething = true;
      return hits;
    } catch (error) {
      // Cut off by the time limit, so nothing was learned about this source either way.
      if (currentDeadline()?.aborted) {
        searchesNotRun++;
        return [];
      }
      if (error instanceof RateLimitedError) {
        rateLimited++;
        // A provider that has blocked the first few queries and produced nothing has made up its mind.
        if (!producedSomething && rateLimited >= FAIL_FAST_CHALLENGES) {
          abandoned = true;
          pacer.cancel();
          return [] as RawHit[];
        }
        // Standing down first would make the next query wait out a five-minute cooloff before it could confirm the block, so the fast exit gets its chance before any cooloff.
        if (producedSomething && !(await pacer.challenged())) abandoned = true;
      } else if (abandoned) {
        return [] as RawHit[];
      } else {
        log.warn("search failed", { source: query.source, error: String(error) });
      }
      failedSources.add(query.source);
      failedQueries++;
      return [] as RawHit[];
    }
  };
  // The other legs use their own hosts and their own clocks, so they run while the searches do rather than after them.
  const legLimitMs =
    Math.max(totalBudget * LEG_SHARE, Math.min(longestLeg + LEG_GRACE_MS, totalBudget)) - (Date.now() - started);
  const onClock = (leg: () => Promise<string[]>) => withDeadline(Math.max(1, legLimitMs), leg);
  const vendorLeg = onClock(runVendorLeg);
  const wellfoundRun = onClock(runWellfoundLeg);
  const catalogLeg = onClock(runCatalogLeg);
  const hitBatches = await withDeadline(Math.max(1, searchEnds - Date.now()), () =>
    mapLimit(queries, searchConcurrency, runQuery),
  );

  if (searchesNotRun && !abandoned) {
    warnings.push(
      `Ran ${queries.length - searchesNotRun} of ${queries.length} web searches in the ${Math.round(searchBudget / 1000)}s allowed, so web coverage is incomplete. ` +
        `Name fewer roles or sources, set BRAVE_API_KEY or SERPER_API_KEY for a faster provider, or pass full_sweep: true to read whole job boards in the background.`,
    );
  }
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
  for (const leg of [vendorLeg, wellfoundRun, catalogLeg]) warnings.push(...(await leg));

  if (!rawHits.length && !catalogJobs.length && !vendorJobs.length && !wellfoundJobs.length) {
    // Abandoned queries never ran, so they count as failed: neither kind is evidence that nothing was posted.
    const unanswered = abandoned ? queries.length : failedQueries + searchesNotRun;
    const verdict =
      queries.length && unanswered >= queries.length
        ? `Search did not complete: all ${queries.length} queries failed, were refused or ran out of time, so this is not evidence that no postings exist.`
        : unanswered
          ? `No postings found, but ${unanswered} of ${queries.length} queries ${searchesNotRun ? "failed or were not run" : "failed"}, so coverage is incomplete.`
          : "No postings matched this search.";
    return emptyResult(
      provider.name,
      sources.map((s) => s.slug),
      warnings.concat(verdict),
      started,
      {
        vendor: vendorMetaOut,
        wellfound: wellfoundMetaOut,
        catalog: catalogMetaOut,
        sweep: sweepMeta,
      },
      searchesNotRun,
    );
  }

  // --- enrichment ----------------------------------------------------------

  // Dedupe on URL before enriching so we do not fetch the same posting twice.
  const uniqueHits = [...new Map(rawHits.map((hit) => [hit.url, hit])).values()].slice(0, MAX_CANDIDATES);
  if (rawHits.length > MAX_CANDIDATES) {
    warnings.push(`Examined the first ${MAX_CANDIDATES} of ${rawHits.length} candidates.`);
  }

  let refusedEnrichment = 0;
  let unreadInTime = 0;
  // Web results whose platform record was read just now, which the liveness check takes as shown, as verify_jobs does.
  const listedByPlatform = new Set<string>();
  const readHit = async (hit: RawHit) => {
    if (currentDeadline()?.aborted) {
      unreadInTime++;
      return null;
    }
    let fields;
    try {
      fields = await enrich(hit);
    } catch (error) {
      // One host refusing must not lose the search, catalog, vendor and Wellfound results this run already has.
      if (error instanceof RateLimitedError || error instanceof BlockedError || error instanceof TransientError) {
        refusedEnrichment++;
        return null;
      }
      throw error;
    }
    // A page cut off mid-read comes back as the search hit alone, which is not a posting anyone read.
    if (currentDeadline()?.aborted) {
      unreadInTime++;
      return null;
    }
    const workplace = fields.workplace ?? classifyWorkplace(null, `${fields.location} ${fields.title}`);
    const job: Job = {
      id: jobId(fields.apply_url),
      title: fields.title,
      company: fields.company,
      location: fields.location,
      remote: remoteForWorkplace(
        workplace,
        fields.remote ?? /remote/i.test(`${fields.location} ${fields.title} ${fields.snippet}`),
      ),
      workplace,
      posted_at: fields.posted_at,
      freshness_confidence: fields.freshness_confidence,
      source: fields.source || sourceForUrl(fields.apply_url),
      apply_url: fields.apply_url,
      snippet: fields.snippet,
      // The enricher reads the whole page; the snippet is 400 characters and almost never reaches the pay, which is usually stated at the foot.
      salary: fields.salary ?? (extractSalary(fields.snippet) || null),
    };
    if (fields.listed) listedByPlatform.add(job.apply_url);
    return { job, closed: Boolean(fields.closed) };
  };
  // Half of what is left, so boards and link checks always get a turn.
  const enriched = await withDeadline(Math.max(1, remaining() / 2), () => mapLimit(uniqueHits, 6, readHit));

  if (unreadInTime) {
    warnings.push(
      `${unreadInTime} search result(s) were not opened before this call's time limit, so this search is incomplete.`,
    );
  }
  if (refusedEnrichment) {
    warnings.push(
      `${refusedEnrichment} candidate posting(s) could not be read because the host refused or failed the request. ` +
        "They are not closed — they are simply unread, and retrying later may return them.",
    );
  }
  const readable = enriched
    .filter((entry) => entry !== null && !entry.closed && entry.job.title)
    .map((entry) => entry!.job);
  // The board readers' own title rule, so a job ruled out on its board cannot return through a web result.
  // The caller's roles widened once: widening the full sweep's already widened list reached titles such as iOS Engineer through Software Engineer in Test.
  const titles = widenRoles(roles, input.role_breadth ?? "broad");
  const openJobs = readable.filter((job) => titleMatches(job.title, titles));
  if (openJobs.length < readable.length) {
    warnings.push(
      `Left out ${readable.length - openJobs.length} web result(s) whose job title does not match the roles.`,
    );
  }

  // --- board expansion ------------------------------------------------------

  // Without this step nothing published today can ever be returned, however many queries ran.
  let boardJobs: Job[] = [];
  // What this run could not read on the boards search led it to, since dropping that would make a gap look like an empty board.
  const boardGaps: string[] = [];
  let discovered: FindJobsResult["meta"]["discovered_boards"];
  const expandableUrls = [...new Set([...uniqueHits.map((h) => h.url), ...readable.map((j) => j.apply_url)])];
  if (input.expand_boards !== false && expandableUrls.length) {
    try {
      const expanded = await withDeadline(Math.max(1, (remaining() * 2) / 3), () =>
        expandBoards({
          urls: expandableUrls,
          freshness_hours: freshnessHours,
          // Raw, not widened: expand_boards widens for itself, and widening an already-widened list is not idempotent.
          roles,
          role_breadth: input.role_breadth,
          exclude: input.exclude,
          // Filtered inside the read, so postings stated to be abroad never take the limit from ones in the place asked for.
          location: input.location,
          remote: input.remote,
          limit: legLimit,
          // Grouped after liveness, below, so a dead requisition cannot hide a live one.
          group_requisitions: false,
          onGap: (warning) => boardGaps.push(warning),
        }),
      );
      boardJobs = expanded.jobs;
      discovered = {
        expanded: expanded.meta.boards_expanded,
        answered: expanded.meta.boards.filter((board) => board.reachable).length,
        ...(expanded.meta.boards_partial ? { partial: expanded.meta.boards_partial.length } : {}),
      };
      if (boardGaps.length) warnings.push(...boardGaps.map((gap) => `Of the boards found through search: ${gap}`));
      log.info("expanded boards during find", {
        boards: expanded.meta.boards_expanded,
        seen: expanded.meta.postings_seen,
        found: boardJobs.length,
      });
    } catch (error) {
      // Discovery already produced results; losing the expansion should degrade the run, not fail it — but say so, because the run is now blind to anything posted today.
      boardGaps.push(String(error));
      warnings.push(
        "Board expansion failed, so this run cannot include postings published in the last day or so: " + String(error),
      );
    }
  }

  // --- dedupe / freshness / liveness --------------------------------------
  // Board records carry an authoritative timestamp, so dedupe's authority rules
  // keep them over the search-derived copy of the same posting.
  // Exact duplicates only here: requisitions sharing a label are grouped after each has passed its own checks.
  const deduped = dedupeExact([...openJobs, ...boardJobs, ...vendorJobs, ...catalogJobs, ...wellfoundJobs]).filter(
    (job) => !excluded(job, input.exclude ?? []) && (input.remote === undefined || job.remote === input.remote),
  );
  const fresh = filterFreshness(deduped, freshnessHours, now);

  // Only a posting that states another country is left out; any other mismatch ranks lower, since place names are too loose to exclude on.
  const eligible = fresh.kept.filter((job) => fit.location(job) !== "abroad");
  if (eligible.length < fresh.kept.length) {
    warnings.push(
      `Left out ${fresh.kept.length - eligible.length} posting(s) stated to be in another country than "${input.location?.trim()}".`,
    );
  }
  const byFit = (a: Job, b: Job) => fit.compare(a, b) || rank(a, b);
  const allRanked = eligible.sort(byFit);
  // Checked in batches and refilled after dead links, so a short limit is never answered "nothing live" while live candidates sit unchecked; bounded, so a board of dead links cannot cost unbounded requests.
  const checkBudget = Math.min(allRanked.length, Math.max(limit * 6, 30));
  const liveness = {
    live: [] as Job[],
    dead: [] as Array<{ job: Job; reason: string }>,
    blocked: 0,
    blockedUrls: [] as string[],
  };
  let considered = 0;
  // Each live job carries its verdict as soon as its batch is checked, so the stopping rule, the shortfall and the answer all group the same rows.
  const blockedLive = new Set<string>();
  const notPostings: Array<{ url: string; page: string }> = [];
  const unchecked = new Set<string>();
  /** Links a platform's own API returned in this run, which is evidence of the job that a page drawn by script cannot give. */
  const listed = new Set([...boardJobs, ...vendorJobs, ...catalogJobs].map((job) => job.apply_url));
  for (const url of listedByPlatform) listed.add(url);
  const verdict = (job: Job): Job => ({
    ...job,
    link_status:
      deps.skipLiveness || unchecked.has(job.apply_url)
        ? "unchecked"
        : blockedLive.has(job.apply_url)
          ? "unconfirmed"
          : "confirmed",
  });
  let outdated = 0;
  /** Asks an undated posting's own page for the date its board omits, and drops it when that page shows it closed or outside the window. */
  const dateFromPage = async (job: Job): Promise<Job | null> => {
    if (job.posted_at) return job;
    let fields;
    try {
      fields = await enrich({ url: job.apply_url, title: job.title, snippet: job.snippet, source: job.source });
    } catch {
      // A refused page leaves the date unknown, which is what the posting already says.
      return job;
    }
    if (fields.closed) return null;
    if (fields.listed) listed.add(job.apply_url);
    if (!fields.posted_at || fields.freshness_confidence === "low") return job;
    const dated = { ...job, posted_at: fields.posted_at, freshness_confidence: fields.freshness_confidence };
    return filterFreshness([dated], freshnessHours, now).kept[0] ?? null;
  };
  const rows = () => groupRequisitions(liveness.live.map(verdict)).length;
  if (deps.skipLiveness) {
    liveness.live = allRanked.slice(0, limit * 2);
    considered = liveness.live.length;
  } else {
    // Rows, not links, are what the limit counts, so a group of same-label requisitions fills one slot.
    const checkAll = async () => {
      while (considered < checkBudget && rows() < limit && !currentDeadline()?.aborted) {
        const taken = allRanked.slice(considered, Math.min(checkBudget, considered + Math.max(limit * 2 - rows(), 2)));
        considered += taken.length;
        const dated = await mapLimit(taken, 6, (job) =>
          wellfoundVerified.has(job.apply_url) ? Promise.resolve(job) : dateFromPage(job),
        );
        const batch = dated.filter((job): job is Job => job !== null);
        outdated += taken.length - batch.length;
        const toCheck = batch.filter((job) => !wellfoundVerified.has(job.apply_url));
        const outcome = toCheck.length
          ? await filterLive(toCheck, 6, listed)
          : {
              live: [] as Job[],
              dead: [] as Array<{ job: Job; reason: string }>,
              blocked: 0,
              blockedUrls: [] as string[],
              notPostings: [] as Array<{ url: string; page: string }>,
            };
        // Restored in rank order, because the leg's postings skipped the check rather than failing it.
        liveness.live.push(
          ...batch.filter((job) => wellfoundVerified.has(job.apply_url) || outcome.live.includes(job)),
        );
        liveness.dead.push(...outcome.dead);
        notPostings.push(...(outcome.notPostings ?? []));
        liveness.blocked += outcome.blocked;
        liveness.blockedUrls.push(
          ...outcome.blockedUrls,
          ...batch.filter((job) => wellfoundUnverified.has(job.apply_url)).map((job) => job.apply_url),
        );
        for (const url of liveness.blockedUrls) blockedLive.add(url);
      }
    };
    await withDeadline(Math.max(1, remaining()), checkAll);
    // Out of time with room left: a job nobody had time to check is still worth returning, marked as such.
    if (remaining() < 1 && considered < allRanked.length && rows() < limit) {
      const rest = allRanked.slice(considered, considered + limit - rows());
      considered += rest.length;
      for (const job of rest) unchecked.add(job.apply_url);
      liveness.live.push(...rest);
      warnings.push(
        `${rest.length} posting(s) were not link-checked before this call's time limit; they are marked unchecked. Run verify_jobs on the ones you want.`,
      );
    }
  }
  // Counted only when the search fell short, since leaving candidates unchecked once the limit is met is the point of checking in batches.
  const stoppedShort = !deps.skipLiveness && allRanked.length > considered && rows() < limit;
  const notChecked = stoppedShort ? allRanked.length - considered : 0;
  if (stoppedShort) {
    warnings.push(
      `Stopped checking links after ${considered} candidate(s) with ${notChecked} not yet checked, short of the ${limit} requested: this search is incomplete, not empty. Raise limit or narrow the search to check the rest.`,
    );
  }

  if (liveness.dead.length) {
    log.info(
      "dropped dead postings",
      liveness.dead.map((d) => `${d.job.apply_url} (${d.reason})`),
    );
    warnings.push(`Dropped ${liveness.dead.length} posting(s) whose apply link no longer resolves to a live posting.`);
  }

  if (outdated) {
    warnings.push(
      `Dropped ${outdated} undated posting(s) whose own page shows they have closed or went up before the ${freshnessHours}h window.`,
    );
  }

  // Each job carries its own result, as verify_jobs does, so a report rendered from these marks what was not confirmed.
  const jobs = groupRequisitions(liveness.live.map(verdict).sort(byFit)).slice(0, limit);
  const undated = jobs.filter((job) => !job.posted_at).length;
  if (undated) {
    warnings.push(undatedWarning(undated));
  }
  const offPlace = jobs.filter((job) => !["match", null].includes(fit.location(job))).length;
  if (offPlace) {
    warnings.push(offPlaceWarning(offPlace, jobs.length, input.location?.trim() ?? ""));
  }
  const unverifiedUrls = jobs
    .flatMap((job) => [job.apply_url, ...(job.alternate_urls ?? [])])
    .filter((url) => blockedLive.has(url));
  const unverifiedLive = unverifiedUrls.length;
  if (unverifiedLive) warnings.push(unverifiedWarning(unverifiedUrls));
  const shells = notPostings.filter(({ url }) => unverifiedUrls.includes(url));
  if (shells.length) warnings.push(notPostingWarning(shells));
  // Only an exhausted candidate list may be called empty; with candidates left unchecked, the warning above already says the search is incomplete.
  if (!jobs.length && !stoppedShort) {
    warnings.push(
      boardGaps.length || catalogMetaOut?.boards_partial
        ? "No live postings matched on what could be read, but some boards were not read in full, so this is not evidence that none exist."
        : "No live postings matched this search in the requested window.",
    );
  }

  return {
    jobs,
    warnings,
    meta: {
      queried_sources: sources.map((s) => s.slug),
      provider: provider.name,
      counts: {
        raw_hits: rawHits.length,
        ...(searchesNotRun ? { searches_not_run: searchesNotRun } : {}),
        after_dedupe: deduped.length,
        after_freshness: fresh.kept.length,
        after_liveness: liveness.live.length,
        returned: jobs.length,
        unverified_live: unverifiedLive,
        ...(notChecked ? { not_checked: notChecked } : {}),
      },
      unverified_urls: unverifiedUrls,
      vendor: vendorMetaOut,
      wellfound: wellfoundMetaOut,
      catalog: catalogMetaOut,
      ...(discovered ? { discovered_boards: discovered } : {}),
      sweep: sweepMeta,
      elapsed_ms: Date.now() - started,
    },
  };
}

/** An answer with no jobs that still carries whatever legs ran, the background sweep's id above all, so a client never parses it from prose. */
function emptyResult(
  provider: string,
  queried: string[],
  warnings: string[],
  started: number,
  legs: Pick<FindJobsResult["meta"], "vendor" | "wellfound" | "catalog" | "sweep"> = {},
  searchesNotRun = 0,
): FindJobsResult {
  return {
    jobs: [],
    warnings,
    meta: {
      queried_sources: queried,
      provider,
      // The same counts a full answer carries, so an empty one still says which searches never ran.
      counts: {
        raw_hits: 0,
        ...(searchesNotRun ? { searches_not_run: searchesNotRun } : {}),
        after_dedupe: 0,
        after_freshness: 0,
        after_liveness: 0,
        returned: 0,
        unverified_live: 0,
      },
      unverified_urls: [],
      ...legs,
      elapsed_ms: Date.now() - started,
    },
  };
}

const resultBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2), "utf8");

/** The warning naming returned links that were not confirmed, built from exactly the links an answer carries. */
export function unverifiedWarning(urls: string[]): string {
  return (
    `${urls.length} of the returned posting(s) could not be confirmed, because the host refused the check, the page did not show the job, or the link redirected to a page that shows the title but not the posting: ` +
    `${urls.join(", ")}. They are not confirmed dead, but their apply links are unverified; retry later if you need certainty.`
  );
}

/** The warning counting returned jobs whose age is unknown. */
export function undatedWarning(count: number): string {
  return (
    `${count} posting(s) carry no trustworthy timestamp; they are returned with ` +
    `posted_at: null and freshness_confidence: "low" so you can judge them yourself.`
  );
}

/** The warning counting returned jobs that do not name the place asked for, which are always listed last. */
function offPlaceWarning(count: number, total: number, place: string): string {
  return `${count} of the ${total} returned posting(s) do not name "${place}" as their location; they are listed after those that do. Check each one before recommending it.`;
}

const OFF_PLACE = /^(\d+) of the (\d+) returned posting\(s\) do not name "(.*)" as their location;/;

/** Warnings that say the search itself is incomplete, which a size limit drops last. */
const COVERAGE =
  /sweep|in part|could not be read|not read|rate-limited|incomplete|not evidence|failed|no usable results/i;

/** How much of a long warning survives when the whole of it would cost a job its place. */
const SHORT_WARNING = 240;

const shorten = (warning: string) =>
  warning.length > SHORT_WARNING ? `${warning.slice(0, SHORT_WARNING).trimEnd()}… (shortened to fit)` : warning;

/** Trims a find_jobs answer to fit the response cap, shortening and then dropping warnings before any job, with every count, link list and warning recomputed from what is kept, so a started sweep's id always reaches the caller; null when even no jobs do not fit. */
export function fitFindJobs(result: FindJobsResult, maxBytes: number): FindJobsResult | null {
  if (resultBytes(result) <= maxBytes) return result;
  const unverified = new Set(result.meta.unverified_urls);
  // Warnings about the returned rows are rebuilt for the rows that are kept; the rest describe the search and stand as they are.
  const perRow = new Set<string>();
  if (unverified.size) perRow.add(unverifiedWarning(result.meta.unverified_urls));
  perRow.add(undatedWarning(result.jobs.filter((job) => !job.posted_at).length));
  const offPlace = result.warnings.map((w) => OFF_PLACE.exec(w)).find(Boolean);
  if (offPlace) perRow.add(offPlace.input);
  const others = result.warnings
    .filter((w) => !perRow.has(w))
    .sort((a, b) => Number(COVERAGE.test(b)) - Number(COVERAGE.test(a)));
  const short = others.map(shorten);
  // The answer with only its first `kept` jobs and the given warnings, every derived field rebuilt from those jobs.
  const build = (kept: number, carried: string[]): FindJobsResult => {
    const jobs = result.jobs.slice(0, kept);
    const omitted = result.jobs.length - kept;
    const urls = jobs
      .flatMap((job) => [job.apply_url, ...(job.alternate_urls ?? [])])
      .filter((url) => unverified.has(url));
    const undated = jobs.filter((job) => !job.posted_at).length;
    const placed = offPlace ? Number(offPlace[2]) - Number(offPlace[1]) : 0;
    const notice =
      `${omitted} job(s) were left off this answer to fit the ${maxBytes}-byte response size limit. ` +
      `Raise BJS_MAX_TOOL_RESULT_BYTES or narrow the search to see them${result.meta.sweep ? `, or poll sweep_results for sweep ${result.meta.sweep.id}` : ""}.`;
    const dropped = others.length - carried.length;
    return {
      ...result,
      jobs,
      warnings: [
        ...(omitted ? [notice] : []),
        ...(urls.length ? [unverifiedWarning(urls)] : []),
        ...(undated ? [undatedWarning(undated)] : []),
        ...(offPlace && kept > placed ? [offPlaceWarning(kept - placed, kept, offPlace[3]!)] : []),
        ...carried,
        ...(dropped ? [`${dropped} more warning(s) did not fit the response size limit.`] : []),
      ],
      meta: {
        ...result.meta,
        counts: { ...result.meta.counts, returned: jobs.length, unverified_live: urls.length },
        unverified_urls: urls,
        ...(omitted ? { omitted_jobs: omitted } : {}),
      },
    };
  };
  // Most jobs first; for each, as many warnings as fit, so a larger cap never fits fewer jobs than a smaller one.
  for (let kept = result.jobs.length; kept >= 0; kept--) {
    const whole = build(kept, others);
    if (resultBytes(whole) <= maxBytes) return whole;
    for (let count = short.length; count >= 0; count--) {
      const candidate = build(kept, short.slice(0, count));
      if (resultBytes(candidate) <= maxBytes) return candidate;
    }
  }
  return null;
}
