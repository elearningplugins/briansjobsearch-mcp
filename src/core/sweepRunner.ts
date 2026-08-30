import { log } from "../log.js";
import { catalogSweep, type CatalogSweepInput } from "./catalogSweep.js";
import { searchRolesForFullSweep } from "./fullSweepRoles.js";
import { buildSweepFilterContract } from "./sweepFilterContract.js";
import { vendorSearch, vendorPlatformsForSources } from "./vendorSearch.js";
import { normalizeRoles } from "./normalize.js";
import { startSweep, type SweepHandle, type SweepRunner } from "./sweepJobs.js";
import type { FindJobsInput } from "./types.js";

/** Shared legs for deep_sweep and the full-sweep kickoff in plan_search / find_jobs. */
export function createSweepRunner(input: CatalogSweepInput): SweepRunner {
  return async ({ onJob, onProgress, signal }) => {
    if (signal?.aborted) throw signal.reason;
    if (vendorPlatformsForSources(input.sources).length) {
      try {
        const vendor = await vendorSearch({
          roles: input.roles,
          sources: input.sources,
          freshness_hours: input.freshness_hours,
          exclude: input.exclude,
          remote: input.remote,
          widen_roles: input.widen_roles ?? false,
          limit: 200,
        });
        for (const job of vendor.jobs) onJob(job);
      } catch (error) {
        log.debug("vendor leg of sweep failed", { error: String(error) });
      }
    }

    const result = await catalogSweep(input, undefined, { onJob, onProgress });
    return { boards_read: result.meta.boards_read, slice_total: result.meta.slice_total };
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
