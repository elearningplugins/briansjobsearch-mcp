import { buildSearchPlan, CATALOG_GUIDANCE, stopGuidance, type SearchPlan } from "./searchPlan.js";
import { searchRolesForFullSweep } from "./fullSweepRoles.js";
import { adjacentRoles, queryRoles } from "./roleSynonyms.js";
import { normalizeRoles } from "./normalize.js";
import { rolePlaceNotes } from "./expandBoards.js";
import { resolveSources } from "./queries.js";
import { selectRoutes, sourceSelectionWarnings } from "./routeRegistry.js";
import { normalizeSources } from "./sources.js";
import { startFullSweep, buildSweepFilterContract, sweepInputFromFindJobs } from "./sweepRunner.js";
import { sweepSlicePreview, type SweepSlicePreview } from "./catalogSweep.js";
import type { CatalogRow } from "./catalog.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import type { SweepHandle } from "./sweepJobs.js";
import type { FindJobsInput } from "./types.js";

export type { SweepHandle };
export { searchRolesForFullSweep } from "./fullSweepRoles.js";

export interface PlanSearchRunDeps {
  startFullSweep?: (input: FindJobsInput) => SweepHandle;
  /** Test seam: the catalog the slice preview counts. */
  catalog?: CatalogRow[];
  /** The response cap the answer must fit, so a sweep is never started whose id cannot reach the caller. */
  maxBytes?: number;
}

export interface PlanSearchResult extends SearchPlan {
  /** True only when a background sweep is running for this plan. */
  full_sweep: boolean;
  sweep_id?: string;
  sweep_status?: string;
  sweep_rejection_reason?: string;
  /** The catalog slice the sweep reads, counted before it starts. */
  sweep_slice?: SweepSlicePreview;
  active_sweeps?: string[];
  /** What the background sweep honors vs what web searches must refine. */
  sweep_filter_contract?: SweepFilterContract;
}

/** About how long a sweep of this many boards takes, from end-to-end runs on one home connection: 51,542 boards in 53 minutes, 198,445 in 3 hours. */
function sweepDuration(boards: number): string {
  const minutes = Math.max(1, Math.round(boards / 1_000));
  const time = minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 30) / 2} hours`;
  return `roughly ${time} for ${boards} board(s) at about 1,000 a minute, longer when platforms rate-limit, then up to an hour checking pay; jobs can be shown as they arrive`;
}

/** A full sweep sends requests to thousands of employers for an hour or more, so it runs only when asked for. */
export function planSearchFullSweep(input: FindJobsInput): boolean {
  return input.full_sweep === true;
}

/** Builds the search plan and, when asked, starts a full catalog sweep server-side; the caller still runs board_discovery and the searches itself. */
export function runPlanSearch(input: FindJobsInput, deps: PlanSearchRunDeps = {}): PlanSearchResult {
  const roles = normalizeRoles(input.roles);
  // Every answer is fitted, an explanation of why no sweep started above all, so a small cap shortens the plan rather than replacing it with a size error.
  const fitted = (result: PlanSearchResult): PlanSearchResult =>
    deps.maxBytes === undefined ? result : (fitPlan(result, deps.maxBytes, true) ?? result);
  // Resolved once, as find_jobs does, so the plan, the preview and the sweep all read the same runnable list and a typo never runs as an empty sweep.
  const named = normalizeSources(input.sources);
  const resolved = resolveSources(named);
  const sourceNotes = [
    ...rolePlaceNotes(normalizeRoles(input.roles)),
    ...(named ? sourceSelectionWarnings(named, resolved, selectRoutes(named)) : []),
  ];
  const normalized = { ...input, roles, ...(named ? { sources: resolved.map((s) => s.slug) } : {}) };
  if (named && !resolved.length) {
    // Planned from the names as given, so nothing searchable plans no searches rather than falling back to every platform.
    const plan = buildSearchPlan({ ...input, roles });
    return fitted({
      ...plan,
      full_sweep: false,
      guidance: [
        "No catalog sweep was started: none of the named sources is a platform this server can search. Call list_sources for valid slugs.",
        ...sourceNotes,
        ...plan.guidance,
      ],
    });
  }
  const fullSweep = planSearchFullSweep(normalized);
  // Web searches and suggestions name only titles worth a search of their own; the sweep still matches variants and leadership titles on every board it reads.
  const searchRoles = fullSweep ? queryRoles(searchRolesForFullSweep(roles, normalized.role_breadth), roles) : roles;
  // Suggestions come from the caller's own roles at their breadth, once, so they name exactly what the sweep widens to; widening the already widened list again reached past a near boundary.
  const adjacent = adjacentRoles(roles, normalized.role_breadth ?? "broad");
  const plan = {
    ...buildSearchPlan({ ...normalized, roles: searchRoles }),
    suggested_adjacent_roles: queryRoles([...roles, ...adjacent], roles).filter((title) => adjacent.includes(title)),
  };

  if (!roles.length) {
    return fitted({
      ...plan,
      full_sweep: false,
      guidance: ["No roles were provided after trimming whitespace.", ...plan.guidance],
    });
  }

  if (!fullSweep) {
    // Offered with its size, so the choice to spend an hour of requests is the user's and an informed one.
    const boards =
      input.use_catalog === false ? 0 : sweepSlicePreview(sweepInputFromFindJobs(normalized), deps.catalog).boards;
    const offer = boards
      ? [
          `No background sweep was started. If this is not enough, offer the user a full sweep: full_sweep: true reads ${boards} board(s), which takes ${sweepDuration(boards)}, and sends that many requests from their network.`,
        ]
      : [];
    return fitted({ ...plan, full_sweep: false, guidance: [...sourceNotes, ...offer, ...plan.guidance] });
  }

  // Counted before kickoff, so a filter that matches nothing but unclassified boards is visible before an hour is spent reading them.
  const slice = sweepSlicePreview(sweepInputFromFindJobs(normalized), deps.catalog);
  const sliceLine =
    `Tell the user it takes ${sweepDuration(slice.boards)}. The catalog sweep reads ${slice.boards} board(s)` +
    (slice.unclassified
      ? `, ${slice.unclassified} of them only because they have no recorded country or industry. Pass catalog_include_unclassified: false for a strict slice of ${slice.boards - slice.unclassified}.`
      : ".");
  // Checked before kickoff: a sweep whose id cannot reach the caller runs on unseen and holds an admission slot.
  const maxBytes = deps.maxBytes;
  if (maxBytes !== undefined) {
    const probe = fitPlan(
      {
        ...plan,
        full_sweep: true,
        sweep_id: "00000000-0000-0000-0000-000000000000",
        sweep_status: "running",
        sweep_slice: slice,
      },
      maxBytes,
    );
    if (!probe) {
      return fitPlan(
        {
          ...plan,
          full_sweep: false,
          guidance: [
            `No catalog sweep was started: even a minimal plan_search answer exceeds the ${maxBytes}-byte response limit, so its sweep_id could not be returned. Raise BJS_MAX_TOOL_RESULT_BYTES, or pass fewer roles.`,
            ...plan.guidance,
          ],
        },
        maxBytes,
        true,
      )!;
    }
  }
  const start = deps.startFullSweep ?? startFullSweep;
  const handle = start(normalized);

  if (handle.status === "rejected") {
    const reason = handle.rejection_reason ?? "Could not start a catalog sweep.";
    return fitted({
      ...plan,
      full_sweep: false,
      sweep_status: "rejected",
      sweep_rejection_reason: reason,
      sweep_slice: slice,
      active_sweeps: handle.active_sweeps,
      guidance: [reason, ...sourceNotes, ...plan.guidance],
    });
  }

  // Built from the very input the sweep was started with, so the contract cannot describe a different search from the one running.
  const sweepFilterContract = buildSweepFilterContract(normalized, sweepInputFromFindJobs(normalized));
  const sweepLine =
    `A full catalog sweep is already running server-side (sweep_id "${handle.id}"). ` +
    "Poll sweep_results with summary_only: true at its poll_after_seconds, and read jobs without it whenever the summary shows new ones; show them as they arrive — the cross-company indexes answer in seconds, the catalog takes longer.";

  // The sweep reads the catalog itself, so a manual catalog step alongside it is redundant work, and was a narrower slice than the sweep it sat beside.
  const { catalog: _manualCatalog, ...withoutCatalog } = plan;
  const result: PlanSearchResult = {
    ...withoutCatalog,
    full_sweep: true,
    sweep_id: handle.id,
    sweep_status: handle.status,
    sweep_slice: slice,
    sweep_filter_contract: sweepFilterContract,
    next_step: {
      ...plan.next_step,
      first: `${sweepLine} While it runs, run the board_discovery queries first, then the searches in priority order, with your web search tool; pass every URL they return to expand_boards.`,
    },
    guidance: [
      sweepLine,
      sliceLine,
      "No catalog_boards step is included: the sweep is already reading that catalog slice, so poll sweep_results instead.",
      ...sourceNotes,
      sweepFilterContract.note,
      ...plan.guidance.filter((line) => line !== CATALOG_GUIDANCE && line !== stopGuidance(input.limit ?? 25)),
    ],
  };
  // Already running, so the id must reach the caller: optional plan content gives way first.
  return fitted(result);
}

const byteSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2), "utf8");

/** Drops optional plan content, lowest priority first, until the answer fits; null when even the minimum does not, unless `best` asks for the smallest form regardless. */
export function fitPlan(result: PlanSearchResult, maxBytes: number, best = false): PlanSearchResult | null {
  if (byteSize(result) <= maxBytes) return result;
  const out: PlanSearchResult = {
    ...result,
    searches: [...result.searches],
    board_discovery: [...result.board_discovery],
    guidance: [...result.guidance],
  };
  const cutSearch = () => {
    out.searches.pop();
    out.omitted_searches = (out.omitted_searches ?? 0) + 1;
  };
  const cutDiscovery = () => {
    out.board_discovery.pop();
    out.omitted_discovery = (out.omitted_discovery ?? 0) + 1;
  };
  // One search and one discovery query are the plan's actionable core, so every optional field gives way before the last of each.
  while (byteSize(out) > maxBytes && out.searches.length > 1) cutSearch();
  while (byteSize(out) > maxBytes && out.board_discovery.length > 1) cutDiscovery();
  if (byteSize(out) > maxBytes) out.suggested_adjacent_roles = [];
  if (byteSize(out) > maxBytes) delete out.sweep_filter_contract;
  if (byteSize(out) > maxBytes) delete out.catalog;
  while (byteSize(out) > maxBytes && out.guidance.length > 1) out.guidance.pop();
  while (byteSize(out) > maxBytes && out.searches.length) cutSearch();
  while (byteSize(out) > maxBytes && out.board_discovery.length) cutDiscovery();
  // With no query left, next_step must not send the caller to run queries this answer no longer holds.
  if (
    !out.searches.length &&
    !out.board_discovery.length &&
    (result.searches.length || result.board_discovery.length)
  ) {
    out.next_step = {
      ...out.next_step,
      first:
        "No search fitted the response size limit, so none is listed here. Raise BJS_MAX_TOOL_RESULT_BYTES to receive the searches.",
    };
  }
  return byteSize(out) <= maxBytes || best ? out : null;
}
