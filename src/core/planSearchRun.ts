import { adjacentRoles } from "./roleSynonyms.js";
import { buildSearchPlan, type SearchPlan } from "./searchPlan.js";
import { startFullSweep } from "./sweepRunner.js";
import type { SweepHandle } from "./sweepJobs.js";
import type { FindJobsInput } from "./types.js";

export type { SweepHandle };

export interface PlanSearchRunDeps {
  startFullSweep?: (input: FindJobsInput) => SweepHandle;
}

export interface PlanSearchResult extends SearchPlan {
  /** False when the caller passed full_sweep: false and got a plan only. */
  full_sweep: boolean;
  sweep_id?: string;
  sweep_status?: string;
}

/** Roles to search when full_sweep is on: asked-for titles plus adjacent ones (always broad). */
export function searchRolesForFullSweep(roles: string[]): string[] {
  // Full-sweep widening is deliberately broad: a QA search should also reach
  // Test Engineer and Quality Engineer. role_breadth still applies to catalog
  // title matching inside the sweep; this only widens the web-search plan.
  return [...new Set([...roles, ...adjacentRoles(roles, "broad")])];
}

/** Full sweep is on by default, but not when the caller asked for search-only. */
export function planSearchFullSweep(input: FindJobsInput): boolean {
  if (input.full_sweep === false) return false;
  if (input.full_sweep === true) return true;
  return input.use_catalog !== false;
}

/**
 * Build the search plan and, by default, start a full catalog sweep server-side.
 *
 * Agents skip deep_sweep constantly because plan_search used to return only
 * instructions. Starting the sweep here makes the catalog leg automatic; the
 * caller still runs board_discovery and precise searches with its own web search.
 */
export function runPlanSearch(input: FindJobsInput, deps: PlanSearchRunDeps = {}): PlanSearchResult {
  const fullSweep = planSearchFullSweep(input);
  const roles = fullSweep ? searchRolesForFullSweep(input.roles) : input.roles;
  const plan = buildSearchPlan({ ...input, roles });

  if (!fullSweep) {
    return { ...plan, full_sweep: false };
  }

  const start = deps.startFullSweep ?? startFullSweep;
  const handle = start(input);
  const sweepLine =
    `A full catalog sweep is already running server-side (sweep_id "${handle.id}"). ` +
    "Poll sweep_results every few seconds and show jobs as they arrive — the cross-company indexes answer in seconds, the catalog takes longer.";

  return {
    ...plan,
    full_sweep: true,
    sweep_id: handle.id,
    sweep_status: handle.status,
    next_step: {
      ...plan.next_step,
      first:
        `${sweepLine} While it runs, execute every query in board_discovery first, then searches, with your web search tool; pass every URL to expand_boards.`,
    },
    guidance: [sweepLine, ...plan.guidance],
  };
}
