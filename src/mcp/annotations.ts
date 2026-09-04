import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/** Outbound fetch with no local persistence or background work. */
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
/**
 * Reads what this process already holds — a static registry, the shipped
 * catalog, a local state file — and reaches no external service.
 *
 * `openWorldHint: true` on such a tool is not a harmless over-declaration: it
 * tells an agent the answer depends on an outside world that may fail or
 * change, when in fact the call is local, cheap and deterministic.
 */
const LOCAL_READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/** Network reach plus non-destructive local side effects (sweeps, learned boards). */
const OPEN_WORLD_SIDE_EFFECT: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
};
/** Local additive write (new timestamped HTML report); not destructive. */
const LOCAL_SIDE_EFFECT: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

/** MCP tool annotations keyed by tool name. */
export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  find_jobs: OPEN_WORLD_SIDE_EFFECT,
  plan_search: OPEN_WORLD_SIDE_EFFECT,
  verify_jobs: READ,
  expand_boards: OPEN_WORLD_SIDE_EFFECT,
  render_report: LOCAL_SIDE_EFFECT,
  discover_wellfound: READ,
  // No network: static registries plus the board-refresh state file.
  list_sources: LOCAL_READ,
  // No network: the shipped catalog file and the learned-boards store.
  catalog_boards: LOCAL_READ,
  scan_site: OPEN_WORLD_SIDE_EFFECT,
  expand_career_page: READ,
  vendor_search: OPEN_WORLD_SIDE_EFFECT,
  deep_sweep: OPEN_WORLD_SIDE_EFFECT,
  // No network: reads this process's own sweep store. The sweep it reports on
  // does reach outward; this call does not.
  sweep_results: LOCAL_READ,
  discover_hacker_news: OPEN_WORLD_SIDE_EFFECT,
  discover_bluesky: OPEN_WORLD_SIDE_EFFECT,
  // No network: pure computation over the input it is handed.
  refine_search: LOCAL_READ,
};
