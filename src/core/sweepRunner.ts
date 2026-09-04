import { log } from "../log.js";
import { catalogSweep, type CatalogSweepDeps, type CatalogSweepInput } from "./catalogSweep.js";
import type { CatalogRow } from "./catalog.js";
import { searchRolesForFullSweep } from "./fullSweepRoles.js";
import { buildSweepFilterContract } from "./sweepFilterContract.js";
import { vendorSearch, vendorPlatformsForSources } from "./vendorSearch.js";
import { wellfoundLeg } from "./wellfoundLeg.js";
import { selectRoutes, routeById } from "./routeRegistry.js";
import { refreshBoardSourcesInBackground, boardRefreshStatus } from "./boardRefresh.js";
import { normalizeRoles } from "./normalize.js";
import { startSweep, type SweepHandle, type SweepRunner } from "./sweepJobs.js";
import { withAbortSignal } from "./deadline.js";
import type { FindJobsInput } from "./types.js";

export interface SweepRunnerDeps {
  catalog?: CatalogRow[];
  expand?: CatalogSweepDeps["expand"];
  /**
   * Location for the Wellfound browse leg.
   *
   * The catalog itself has no location filter — it slices by country — so this
   * does not belong on CatalogSweepInput. Wellfound's `/role/l/<role>/<place>`
   * page is the one leg in a sweep that can use a plain location term, and
   * omitting it just means the remote list alone.
   */
  wellfoundLocation?: string;
  /** Injected so the leg can be tested without touching the network. */
  wellfound?: typeof wellfoundLeg;
  /** Injected for the same reason: a test must not query a live index. */
  vendorSearch?: typeof vendorSearch;
  /** Stand in for the catalog leg itself. Only for tests. */
  sweep?: typeof catalogSweep;
  /** Injected so a test can drive the board-refresh trigger without a network. */
  boardRefresh?: {
    status: typeof boardRefreshStatus;
    start: typeof refreshBoardSourcesInBackground;
  };
}

/** Shared legs for deep_sweep and the full-sweep kickoff in plan_search / find_jobs. */
export function createSweepRunner(
  input: CatalogSweepInput,
  deps: SweepRunnerDeps = {},
): SweepRunner {
  return async ({ onJob, onProgress, onWarning, onLeg, signal }) => {
    if (signal?.aborted) throw signal.reason;

    // Every leg is declared before any of them runs, so a caller polling one
    // second in sees the whole shape of the run rather than the legs that
    // happen to have started. A leg not selected is listed as skipped with the
    // reason, which is the difference between "not searched" and "searched and
    // found nothing".
    const selection = selectRoutes(input.sources);
    const selected = new Set(selection.routes.map((r) => r.id));
    const leg = (id: string, update: Parameters<NonNullable<typeof onLeg>>[2]) =>
      onLeg?.(id, routeById(id)?.label ?? id, update);
    for (const id of ["smartrecruiters-index", "workable-index", "wellfound-roles", "catalog"]) {
      const route = routeById(id);
      if (!route) continue;
      leg(id, {
        state: selected.has(id) ? "pending" : "skipped",
        ...(selected.has(id) ? {} : { detail: `not selected by sources: ${(input.sources ?? []).join(", ") || "none"}` }),
      });
    }
    // Board discovery is not a leg of this sweep and must not be described as
    // one: what Hacker News and Bluesky learn lands in the catalog for the
    // *next* sweep, because this sweep's slice is already chosen. So it starts
    // in the background and the run says which run the boards will reach.
    const refreshStatus = deps.boardRefresh?.status ?? boardRefreshStatus;
    const startRefresh = deps.boardRefresh?.start ?? refreshBoardSourcesInBackground;
    const refresh = refreshStatus();
    if (refresh.enabled && refresh.stale.length) {
      onWarning?.(
        `The board sources ${refresh.stale.join(" and ")} are stale and a refresh has started in the background. ` +
          "Boards it learns enter the next search, not this one.",
      );
      startRefresh();
    }
    const platforms = vendorPlatformsForSources(input.sources);
    // Both Wellfound routes answer to the one selector, so excluding Wellfound
    // from `sources` excludes the browse leg with it, and naming it enables
    // both. That equivalence is the registry's job, not this function's.
    const runWellfound = selectRoutes(input.sources).routes.some((route) => route.id === "wellfound-roles");
    /** Says what a lost fast path costs, in the terms someone watching feels it. */
    const quiet = (what: string) =>
      onWarning?.(
        `The cross-company index leg (${platforms.join(", ")}) ${what}. ` +
          "The sweep continues on the catalog alone, which reads boards one at a time — " +
          "expect the first result to take much longer than usual.",
      );
    // A source filter that names no index platform removes the fast path
    // entirely — silently, because there is no failure to report. Asking for
    // "greenhouse, lever, ashby", which is the most natural request a job
    // seeker makes, costs the two platforms that answer for every company on
    // them in one request, and the run is a cold catalog crawl from the first
    // second. That is a legitimate thing to ask for; it is not a legitimate
    // thing to discover from a status bar that sits empty.
    if (!platforms.length && input.sources?.length) {
      onWarning?.(
        `No cross-company index covers ${input.sources.join(", ")}, so this sweep has no fast leg: ` +
          "it reads catalogued boards one at a time from the first second. Add smartrecruiters or " +
          "workable to `sources`, or drop the filter, for results in seconds rather than minutes.",
      );
    }
    for (const platform of ["smartrecruiters", "workable"] as const) {
      if (platforms.includes(platform)) leg(`${platform}-index`, { state: "running" });
    }
    if (platforms.length) {
      try {
        const vendor = await withAbortSignal(signal, () =>
          (deps.vendorSearch ?? vendorSearch)({
            roles: input.roles,
            sources: input.sources,
            freshness_hours: input.freshness_hours,
            exclude: input.exclude,
            remote: input.remote,
            widen_roles: input.widen_roles ?? false,
            limit: 200,
          }),
        );
        for (const job of vendor.jobs) onJob(job);
        // Exhausted is the whole distinction between complete and capped here:
        // the leg stops before a request that would overrun its budget, and a
        // caller reading "complete" would take unsearched titles for absent ones.
        for (const platform of platforms) {
          leg(`${platform}-index`, {
            state: vendor.meta.exhausted ? "complete" : "capped",
            requests: vendor.meta.queries,
            jobs: vendor.jobs.length,
            unit: "queries",
            candidates: vendor.meta.queries,
            ...(vendor.meta.exhausted ? {} : { detail: "stopped before a request that would overrun the vendor budget" }),
          });
        }
        // vendorSearch does not throw when a platform refuses it — it returns
        // the failure as a warning and an empty list, and every one of those
        // warnings was being dropped on the floor here. That, and not the catch
        // below, is the path a real outage takes.
        for (const warning of vendor.warnings) onWarning?.(warning);
        if (vendor.warnings.length && !vendor.jobs.length) quiet("returned nothing");
      } catch (error) {
        // This is the leg that makes a sweep feel fast. SmartRecruiters and
        // Workable answer for every company on them in one request, which is
        // why the first job usually arrives in seconds rather than minutes —
        // and the catalog leg behind it is 126,000 boards read one at a time.
        //
        // So when this fails the run does not fail; it goes quiet, for as long
        // as the catalog takes to reach a match. Logging that at debug meant
        // the one observable difference between "working" and "the fast path
        // is gone" was invisible to everyone watching a status bar.
        log.warn("vendor leg of sweep failed", { error: String(error) });
        for (const platform of platforms) leg(`${platform}-index`, { state: "failed", detail: String(error) });
        quiet(`failed: ${String(error)}`);
      }
    }

    // Additive to the web `site:wellfound.com` query, not a replacement for it:
    // this leg exists because that query missed a live posting fourteen hours
    // old. It runs before the catalog because the catalog is the long pole, and
    // its own pacing keeps it to about fifteen seconds either way.
    if (runWellfound && !input.roles.length) {
      leg("wellfound-roles", { state: "skipped", detail: "no roles were given" });
    }
    if (runWellfound && input.roles.length) {
      if (signal?.aborted) throw signal.reason;
      leg("wellfound-roles", { state: "running" });
      const run = deps.wellfound ?? wellfoundLeg;
      const wellfound = await withAbortSignal(signal, () =>
        run({
          roles: input.roles,
          location: deps.wellfoundLocation,
          freshness_hours: input.freshness_hours,
          exclude: input.exclude,
        }),
      );
      for (const job of wellfound.jobs) onJob(job);
      for (const warning of wellfound.warnings) onWarning?.(warning);
      leg("wellfound-roles", {
        // A 429 stopped discovery early: what came back is partial, and
        // "complete" would say the opposite.
        state: wellfound.meta.rate_limited ? "capped" : "complete",
        requests: wellfound.meta.pages.length + wellfound.meta.urls_verified,
        candidates: wellfound.meta.urls_found,
        unit: "posting URLs",
        jobs: wellfound.meta.jobs,
        rate_limited: wellfound.meta.rate_limited,
        ...(wellfound.meta.rate_limited ? { detail: "Wellfound rate-limited the browse pages" } : {}),
      });
    }

    if (selected.has("catalog")) leg("catalog", { state: "running" });
    let result;
    try {
      result = await (deps.sweep ?? catalogSweep)(input, deps.catalog, {
        expand: deps.expand,
        onJob,
        onProgress,
        onWarning,
        signal,
      });
    } catch (error) {
      // Cancellation is the caller ending the run, not the leg failing; it has
      // to keep propagating or a cancelled sweep would report itself done.
      if (signal?.aborted) throw error;
      // Everything else: the catalog is the longest leg and the likeliest to
      // die, and the jobs the index and Wellfound legs already published are
      // real. Losing them because the last leg fell over is the failure mode
      // #74 exists to remove.
      leg("catalog", { state: "failed", detail: String(error) });
      onWarning?.(
        `The catalog leg failed: ${String(error)}. The jobs already found stand; ` +
          "the catalogued boards it had not yet reached went unread.",
      );
      return { boards_read: 0, slice_total: 0 };
    }
    const throttled = Object.values(result.meta.throttled ?? {}).reduce((a, b) => a + b, 0);
    leg("catalog", {
      state: result.meta.exhausted ? "complete" : "capped",
      candidates: result.meta.boards_read,
      unit: "boards",
      jobs: result.jobs.length,
      rate_limited: throttled > 0,
      ...(result.meta.exhausted
        ? {}
        : { detail: `read ${result.meta.boards_read} of ${result.meta.slice_total} catalogued boards before its bound` }),
    });
    return {
      boards_read: result.meta.boards_read,
      slice_total: result.meta.slice_total,
      throttled: result.meta.throttled,
    };
  };
}

export function sweepInputFromFindJobs(input: FindJobsInput): CatalogSweepInput {
  const roles = searchRolesForFullSweep(normalizeRoles(input.roles));
  const sweep: CatalogSweepInput = {
    roles,
    sources: input.sources,
    country: input.catalog_country,
    industry: input.catalog_industry,
    freshness_hours: input.freshness_hours,
    exclude: input.exclude,
    remote: input.remote,
    role_breadth: "broad",
    widen_roles: false,
    exhaustive: true,
    concurrency: 8,
  };
  sweep.filter_contract = buildSweepFilterContract(input, sweep);
  return sweep;
}

/** Start an exhaustive catalog + index sweep. Returns immediately with a handle. */
export function startFullSweep(input: FindJobsInput): SweepHandle {
  const roles = normalizeRoles(input.roles);
  if (!roles.length) {
    return {
      id: "",
      status: "rejected",
      rejection_reason: "No roles were provided after trimming whitespace.",
    };
  }
  const normalized = { ...input, roles };
  const sweepInput = sweepInputFromFindJobs(normalized);
  return startSweep(sweepInput, createSweepRunner(sweepInput));
}

export { buildSweepFilterContract, type SweepFilterContract } from "./sweepFilterContract.js";
