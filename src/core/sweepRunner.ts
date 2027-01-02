import { log } from "../log.js";
import type { SkippedBoard } from "./skippedBoards.js";
import { catalogSweep, type CatalogSweepDeps, type CatalogSweepInput } from "./catalogSweep.js";
import type { CatalogRow } from "./catalog.js";
import { searchRolesForFullSweep } from "./fullSweepRoles.js";
import { buildSweepFilterContract } from "./sweepFilterContract.js";
import { vendorSearch, vendorPlatformsForSources } from "./vendorSearch.js";
import { wellfoundLeg } from "./wellfoundLeg.js";
import { selectRoutes, routeById, normalizeSources } from "./routeRegistry.js";
import { refreshBoardSourcesInBackground, boardRefreshStatus } from "./boardRefresh.js";
import { normalizeRoles } from "./normalize.js";
import { allDefaultSources } from "./sources.js";
import { startSweep, type SweepHandle, type SweepRunner } from "./sweepJobs.js";
import { withAbortSignal } from "./deadline.js";
import { locationJudge } from "./location.js";
import type { FindJobsInput } from "./types.js";

export interface SweepRunnerDeps {
  catalog?: CatalogRow[];
  expand?: CatalogSweepDeps["expand"];
  /** Location for the Wellfound browse leg. */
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
export function createSweepRunner(input: CatalogSweepInput, deps: SweepRunnerDeps = {}): SweepRunner {
  return async ({ onJob: publish, onRevise, onProgress, onWarning, onLeg, signal, onSkipped }) => {
    let readSkipped: (() => SkippedBoard[]) | undefined;
    if (signal?.aborted) throw signal.reason;
    // The place asked for, or the catalog's country, filters jobs too: picking employers by country still returned their jobs abroad. Only a job surely stated to be in another country is left out; one with no location, or remote anywhere, stays.
    // A location that names no place, such as "Remote", falls back to the country.
    const judgedBy = [input.location?.trim(), input.country?.trim()].find((place) => place && locationJudge(place));
    const judge = locationJudge(judgedBy);
    let abroad = 0;
    const onJob: typeof publish = (job) => {
      if (judge?.(job.location, job.remote) === "abroad") abroad++;
      else publish(job);
    };
    const reportAbroad = () => {
      if (abroad) {
        onWarning?.(
          `Left out ${abroad} job(s) stated to be in another country than "${judgedBy}". Jobs with no location, or remote anywhere, are kept.`,
        );
      }
    };
    // Kept so a leg that dies late reports the coverage it did reach; returning zeroes made the store overwrite real progress with them.
    let reached = { boards_read: 0, slice_total: 0 };
    const trackProgress: typeof onProgress = (progress) => {
      reached = { boards_read: progress.boards_read, slice_total: progress.slice_total };
      onProgress(progress);
    };

    // Every leg is declared before any of them runs, so a caller sees the whole shape of the run at once.
    const selection = selectRoutes(input.sources);
    const selected = new Set(selection.routes.map((r) => r.id));
    const leg = (id: string, update: Parameters<NonNullable<typeof onLeg>>[2]) =>
      onLeg?.(id, routeById(id)?.label ?? id, update);
    for (const id of ["smartrecruiters-index", "workable-index", "wellfound-roles", "catalog"]) {
      const route = routeById(id);
      if (!route) continue;
      leg(id, {
        state: selected.has(id) ? "pending" : "skipped",
        ...(selected.has(id)
          ? {}
          : { detail: `not selected by sources: ${(input.sources ?? []).join(", ") || "none"}` }),
      });
    }
    // Board discovery is not a leg of this sweep: what it learns lands in the catalog for the next one.
    const refreshStatus = deps.boardRefresh?.status ?? boardRefreshStatus;
    const startRefresh = deps.boardRefresh?.start ?? refreshBoardSourcesInBackground;
    // Keeping the catalog current must never fail a search, so the whole check sits inside a boundary rather than only the refresh itself.
    try {
      const refresh = refreshStatus();
      if (refresh.enabled && refresh.stale.length) {
        onWarning?.(
          `The board sources ${refresh.stale.join(" and ")} are stale and a refresh has started in the background. ` +
            "Boards it learns enter the next search, not this one.",
        );
        startRefresh();
      }
    } catch (error) {
      onWarning?.(`The board-refresh schedule could not be read: ${String(error)}. The search is unaffected.`);
    }
    const platforms = vendorPlatformsForSources(input.sources);
    // Both Wellfound routes answer to one selector, so naming or omitting it moves them together.
    const runWellfound = selectRoutes(input.sources).routes.some((route) => route.id === "wellfound-roles");
    /** Says what a lost fast path costs, in the terms someone watching feels it. */
    const quiet = (what: string) =>
      onWarning?.(
        `The cross-company index leg (${platforms.join(", ")}) ${what}. ` +
          "The sweep continues on the catalog alone, which reads boards one at a time — " +
          "expect the first result to take much longer than usual.",
      );
    // A source filter that names no index platform removes the fast path entirely — silently, because there is no failure to report.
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
            // The place this runner filters on below, so the index limit is not spent on postings that filter will drop.
            location: judgedBy,
            remote: input.remote,
            widen_roles: input.widen_roles ?? false,
            role_breadth: input.role_breadth,
            asked_roles: input.asked_roles,
            limit: 200,
            // A full sweep keeps no clock, so every widened title gets its first page on both platforms and more besides.
            max_queries: 160,
            // The stream keeps separate requisitions apart, so the index must hand each one over.
            group_requisitions: false,
          }),
        );
        for (const job of vendor.jobs) onJob(job);
        // Per platform, never the aggregate: one platform failing while the other answers is exactly what a per-leg lifecycle exists to show.
        for (const platform of platforms) {
          const meta = vendor.meta.per_platform?.[platform];
          const truncated = meta ? meta.truncated === true : vendor.meta.truncated === true;
          const complete = (meta ? meta.exhausted : vendor.meta.exhausted) && !truncated;
          const state = meta?.failed ? "failed" : complete ? "complete" : "capped";
          leg(`${platform}-index`, {
            state,
            requests: meta?.queries ?? 0,
            jobs: meta?.jobs ?? 0,
            unit: "queries",
            candidates: meta?.queries ?? 0,
            ...(state === "failed"
              ? { detail: meta?.warnings[0] ?? "the platform refused or errored" }
              : state === "capped"
                ? {
                    detail: truncated
                      ? `the sweep kept ${vendor.meta.returned} of ${vendor.meta.matched} matching postings from the indexes; the rest were cut by its limit`
                      : "stopped before a request that would overrun the vendor budget",
                  }
                : {}),
          });
        }
        // vendorSearch does not throw when a platform refuses it — it returns the failure as a warning and an empty list, and every one of those warnings was being dropped on the floor here.
        for (const warning of vendor.warnings) onWarning?.(warning);
        if (vendor.warnings.length && !vendor.jobs.length) quiet("returned nothing");
      } catch (error) {
        // This is the leg that makes a sweep feel fast.
        log.warn("vendor leg of sweep failed", { error: String(error) });
        for (const platform of platforms) leg(`${platform}-index`, { state: "failed", detail: String(error) });
        quiet(`failed: ${String(error)}`);
      }
    }

    // Additive to the `site:wellfound.com` query, which is the query that missed a live 14-hour-old posting.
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
          location: deps.wellfoundLocation ?? input.location,
          freshness_hours: input.freshness_hours,
          exclude: input.exclude,
          remote: input.remote,
          // The same title rule as the other legs: the roles as given unless the caller asked to widen, then at the breadth asked for.
          widen_roles: input.widen_roles ?? false,
          role_breadth: input.role_breadth,
          asked_roles: input.asked_roles,
        }),
      );
      for (const job of wellfound.jobs) onJob(job);
      for (const warning of wellfound.warnings) onWarning?.(warning);
      // Failed when no browse page answered at all, capped when some did not: "complete" on a silent outage is exactly the ambiguity the lifecycle exists to remove.
      const wellfoundBounded = wellfound.meta.read < wellfound.meta.planned;
      const wellfoundCut = wellfound.meta.urls_found > wellfound.meta.urls_verified;
      const wellfoundState = wellfound.meta.failed
        ? "failed"
        : wellfound.meta.rate_limited ||
            wellfound.meta.refused > 0 ||
            wellfound.meta.unverified_live > 0 ||
            wellfound.meta.unreachable > 0 ||
            wellfoundBounded ||
            wellfoundCut
          ? "capped"
          : "complete";
      leg("wellfound-roles", {
        state: wellfoundState,
        requests: wellfound.meta.requests,
        candidates: wellfound.meta.urls_found,
        unit: "posting URLs",
        jobs: wellfound.meta.jobs,
        rate_limited: wellfound.meta.rate_limited,
        ...(wellfoundState === "failed"
          ? {
              detail:
                wellfound.meta.failure_reason === "verification"
                  ? "Wellfound refused every posting page, though its browse pages read fine"
                  : "no Wellfound browse page could be reached",
            }
          : wellfound.meta.rate_limited
            ? { detail: "Wellfound rate-limited the requests" }
            : wellfound.meta.refused > 0
              ? { detail: `${wellfound.meta.refused} Wellfound posting page(s) were refused or failed` }
              : wellfound.meta.unverified_live > 0
                ? {
                    detail: `${wellfound.meta.unverified_live} posting(s) returned without a liveness check, because Wellfound refused it`,
                  }
                : wellfound.meta.unreachable > 0
                  ? { detail: `${wellfound.meta.unreachable} browse page(s) could not be reached` }
                  : wellfoundBounded
                    ? {
                        detail: `read ${wellfound.meta.read} of ${wellfound.meta.planned} browse pages before its bound`,
                      }
                    : wellfoundCut
                      ? {
                          detail: `verified ${wellfound.meta.urls_verified} of ${wellfound.meta.urls_found} matching Wellfound postings; the rest were cut by its limit`,
                        }
                      : {}),
      });
    }

    if (selected.has("catalog")) leg("catalog", { state: "running" });
    let result;
    try {
      result = await (deps.sweep ?? catalogSweep)(input, deps.catalog, {
        expand: deps.expand,
        onJob,
        onRevise,
        onProgress: trackProgress,
        onWarning,
        signal,
        onSkipped: (read) => {
          readSkipped = read;
          onSkipped?.(read);
        },
      });
    } catch (error) {
      // Cancellation is the caller ending the run, not the leg failing; it has to keep propagating or a cancelled sweep would report itself done.
      if (signal?.aborted) throw error;
      // The catalog is the longest leg and the likeliest to die, and the other legs' jobs are already real.
      leg("catalog", { state: "failed", detail: String(error) });
      onWarning?.(
        `The catalog leg failed after reading ${reached.boards_read} of ${reached.slice_total} boards: ${String(error)}. ` +
          "The jobs already found stand; the boards it had not yet reached went unread.",
      );
      reportAbroad();
      return readSkipped ? { ...reached, skipped_boards: readSkipped(), skipped_boards_partial: true } : reached;
    }
    const throttled = Object.values(result.meta.throttled ?? {}).reduce((a, b) => a + b, 0);
    // A failed page and a board refused on its own are both boards nobody read; neither may pass as coverage.
    const failed = (result.meta.boards_failed ?? 0) + (result.meta.boards_unreadable ?? 0);
    const unconfirmed = result.meta.boards_unconfirmed ?? 0;
    const gaps = [
      !result.meta.exhausted
        ? `read ${result.meta.boards_read} of ${result.meta.slice_total} catalogued boards before its bound`
        : undefined,
      failed ? `${failed} of ${result.meta.slice_total} catalogued boards could not be read` : undefined,
      unconfirmed
        ? `${unconfirmed} of ${result.meta.slice_total} catalogued boards were not read because their host could not be confirmed public`
        : undefined,
      throttled
        ? `${throttled} of ${result.meta.slice_total} catalogued boards were still refused with HTTP 429`
        : undefined,
      result.meta.boards_partial
        ? `${result.meta.boards_partial} of ${result.meta.slice_total} catalogued boards were read only in part`
        : undefined,
    ].filter((gap): gap is string => Boolean(gap));
    const detail = gaps.length ? gaps.join("; ") : undefined;
    // Failed when boards were attempted and not one answered: a leg that learned nothing is not a partial read.
    const noneAnswered = result.meta.boards_read > 0 && failed + unconfirmed + throttled >= result.meta.boards_read;
    leg("catalog", {
      state: noneAnswered ? "failed" : detail ? "capped" : "complete",
      candidates: result.meta.boards_read,
      unit: "boards",
      jobs: result.jobs.length,
      rate_limited: throttled > 0,
      ...(detail ? { detail } : {}),
    });
    reportAbroad();
    return {
      boards_read: result.meta.boards_read,
      slice_total: result.meta.slice_total,
      throttled: result.meta.throttled,
      throttle_recovered: result.meta.throttle_recovered,
      ...(result.meta.boards_partial ? { boards_partial: result.meta.boards_partial } : {}),
      skipped_boards: result.skipped,
    };
  };
}

export function sweepInputFromFindJobs(input: FindJobsInput): CatalogSweepInput {
  const roles = searchRolesForFullSweep(normalizeRoles(input.roles), input.role_breadth);
  const sources = normalizeSources(input.sources);
  const sweep: CatalogSweepInput = {
    roles,
    asked_roles: normalizeRoles(input.roles),
    // The whole default list is the same request as naming none, and reads the same routes.
    sources: allDefaultSources(sources) ? undefined : sources,
    location: input.location?.trim() || undefined,
    country: input.catalog_country,
    industry: input.catalog_industry,
    ...(input.catalog_include_unclassified === undefined
      ? {}
      : { include_unclassified: input.catalog_include_unclassified }),
    freshness_hours: input.freshness_hours ?? 24,
    exclude: input.exclude,
    remote: input.remote,
    role_breadth: input.role_breadth ?? "broad",
    widen_roles: false,
    exhaustive: true,
    concurrency: 8,
  };
  sweep.filter_contract = buildSweepFilterContract(input, sweep);
  return sweep;
}

/** Start an exhaustive catalog + index sweep. Returns immediately with a handle. */
export function startFullSweep(input: FindJobsInput, deps: SweepRunnerDeps = {}): SweepHandle {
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
  // Threaded, or the filter contract's claim that the browse leg applies a location term would be false of every sweep production actually starts.
  return startSweep(sweepInput, createSweepRunner(sweepInput, deps));
}

export { buildSweepFilterContract, type SweepFilterContract } from "./sweepFilterContract.js";
