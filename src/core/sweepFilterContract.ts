import type { CatalogSweepInput } from "./catalogSweep.js";
import type { FindJobsInput } from "./types.js";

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
  note: string;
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
    note:
      "The sweep reads every board in the selected catalog slice plus any allowed cross-company indexes. " +
      "Titles are widened broadly (QA also matches SDET, Test Engineer, Quality Engineer, Software Engineer in Test, etc.). " +
      "Use the web-search queries from plan_search for keyword, location, or seniority refinements.",
  };
}
