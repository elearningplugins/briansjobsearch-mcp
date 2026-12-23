// Which tools a client is offered, as against which it may call.
import type { ListToolsResult, McpServer } from "@modelcontextprotocol/server";

// Tools kept callable but off the default listing, each with the reason it is no longer worth a client's context.
export const HIDDEN_TOOLS: Record<string, string> = {
  discover_wellfound: "Runs automatically as the wellfound-roles leg of find_jobs and every sweep (#73).",
  discover_hacker_news:
    "Runs on the board-refresh cadence rather than per search (#75); its boards reach searches through the catalog.",
  discover_bluesky:
    "Runs on the board-refresh cadence rather than per search (#75); its boards reach searches through the catalog.",
  vendor_search: "Runs automatically as the cross-company index leg of find_jobs and every sweep.",
  deep_sweep: "plan_search starts the same sweep by default and returns its id; call this only to start a second one.",
  refine_search:
    "Its policy is expressible in ordinary find_jobs and plan_search inputs; it spent 4,935 bytes of listing on a helper.",
};

/** True when the caller has asked to see the internal legs. */
export function advancedToolsEnabled(env = process.env): boolean {
  const flag = env.BJS_ADVANCED_TOOLS;
  return flag === "1" || flag === "true";
}

/** The tools listed by default: everything that is not hidden. */
export function isHidden(name: string, env = process.env): boolean {
  return !advancedToolsEnabled(env) && name in HIDDEN_TOOLS;
}

// Filters `tools/list` with middleware around the SDK's own handler, so definitions cannot drift from what it dispatches.
export function applyToolSurface(server: McpServer, env = process.env): void {
  server.server.use("tools/list", async (request, ctx, next) => {
    const result = (await next(request, ctx)) as ListToolsResult;
    return { ...result, tools: result.tools.filter((tool) => !isHidden(tool.name, env)) };
  });
}
