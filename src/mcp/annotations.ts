import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/** Outbound fetch plus ephemeral state (sweep memory, learned-board append). */
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
/** Local additive write (new timestamped HTML report); not destructive. */
const SIDE_EFFECT: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/** MCP tool annotations keyed by tool name. */
export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  find_jobs: READ,
  plan_search: READ,
  verify_jobs: READ,
  expand_boards: READ,
  render_report: SIDE_EFFECT,
  discover_wellfound: READ,
  list_sources: READ,
  catalog_boards: READ,
  scan_site: READ,
  expand_career_page: READ,
  vendor_search: READ,
  deep_sweep: READ,
  sweep_results: READ,
  discover_hacker_news: READ,
  discover_bluesky: READ,
  refine_search: READ,
};
