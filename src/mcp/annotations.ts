import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, openWorldHint: true };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/** MCP tool annotations keyed by tool name. */
export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  find_jobs: WRITE,
  plan_search: READ,
  verify_jobs: READ,
  expand_boards: READ,
  render_report: DESTRUCTIVE,
  discover_wellfound: READ,
  list_sources: READ,
  catalog_boards: READ,
  scan_site: READ,
  expand_career_page: READ,
  vendor_search: READ,
  deep_sweep: WRITE,
  sweep_results: READ,
  discover_hacker_news: WRITE,
  discover_bluesky: WRITE,
  refine_search: READ,
};
