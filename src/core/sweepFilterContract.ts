import type { CatalogSweepInput } from "./catalogSweep.js";
import type { FindJobsInput } from "./types.js";
import { selectRoutes, type RouteFilter } from "./routeRegistry.js";

/** Every filter a caller can state, so a leg can say which it honors. */
export const ALL_FILTERS: RouteFilter[] = [
  "roles",
  "keywords",
  "location",
  "seniority",
  "remote",
  "exclude",
  "freshness_hours",
  "country",
  "industry",
];

/**
 * What one leg does with the filters, rather than what the run does overall.
 *
 * The run-level contract was true and not enough. It said `location` was not
 * applied, which was right for the catalog and wrong for the Wellfound browse
 * leg, whose located page is the only place in a sweep a plain location term
 * means anything. A caller reading one line for a run of five legs cannot tell
 * which results were narrowed by what.
 */
export interface LegFilterContract {
  leg: string;
  label: string;
  applies: RouteFilter[];
  not_applied: RouteFilter[];
}

export interface SweepFilterContract {
  /** Filters the sweep applies when reading indexes and the catalog. */
  applies: {
    roles: string[];
    role_breadth: "near" | "broad";
    freshness_hours: number;
    sources: string[] | null;
    catalog_country: string | null;
    catalog_industry: string | null;
    remote: boolean | null;
    exclude: string[] | null;
  };
  /** plan_search / find_jobs fields not applied — refine with web searches. */
  not_applied: string[];
  /** The same question answered per leg, because the legs disagree. */
  legs: LegFilterContract[];
  note: string;
}

/** Which filters each selected leg honors, taken from the route registry. */
export function legFilterContracts(sources?: string[]): LegFilterContract[] {
  return selectRoutes(sources).routes
    // Discovery routes emit boards and URLs rather than jobs, so "which filters
    // did it apply to its results" is not a question they answer.
    .filter((route) => route.output === "jobs" || route.id === "wellfound-roles")
    .map((route) => ({
      leg: route.id,
      label: route.label,
      applies: [...route.filters],
      not_applied: ALL_FILTERS.filter((filter) => !route.filters.includes(filter)),
    }));
}

export function buildSweepFilterContract(
  input: FindJobsInput,
  sweep: CatalogSweepInput,
): SweepFilterContract {
  const notApplied: string[] = [];
  if (input.keywords?.length) notApplied.push("keywords");
  if (input.location?.trim()) notApplied.push("location");
  if (input.seniority?.trim()) notApplied.push("seniority");

  return {
    applies: {
      roles: sweep.roles,
      role_breadth: sweep.role_breadth ?? "broad",
      freshness_hours: sweep.freshness_hours ?? 24,
      sources: sweep.sources?.length ? sweep.sources : null,
      catalog_country: sweep.country ?? null,
      catalog_industry: sweep.industry ?? null,
      remote: input.remote ?? null,
      exclude: input.exclude?.length ? input.exclude : null,
    },
    not_applied: notApplied,
    legs: legFilterContracts(sweep.sources),
    note:
      "The sweep reads every board in the selected catalog slice plus any allowed cross-company indexes. " +
      "Titles are widened broadly (QA also matches SDET, Test Engineer, Quality Engineer, Software Engineer in Test, etc.). " +
      "Use the web-search queries from plan_search for keyword, location, or seniority refinements. " +
      "`legs` says which filters each leg applied to its own results, because they differ — the Wellfound " +
      "browse leg uses a location term, and the catalog slices by country instead.",
  };
}
