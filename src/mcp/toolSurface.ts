// Which tools a client is offered, as against which it may call.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, type ListToolsResult } from "@modelcontextprotocol/sdk/types.js";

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
  cancel_sweep: "For hosts that keep one server alive across conversations; a disconnect already stops every sweep.",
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

// Filters `tools/list` by wrapping the SDK's own handler, so definitions cannot drift from what it dispatches.
export function applyToolSurface(server: McpServer, env = process.env): void {
  const inner = server.server;
  // Reaching into the SDK's private handler map is the price of filtering the listing without reimplementing it.
  const handlers = (
    inner as unknown as {
      _requestHandlers?: Map<string, (request: unknown, extra: unknown) => Promise<unknown>>;
    }
  )._requestHandlers;
  const existing = handlers?.get(ListToolsRequestSchema.shape.method.value);
  if (!existing) return;

  inner.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = (await existing(request, extra)) as ListToolsResult;
    return { ...result, tools: result.tools.filter((tool) => !isHidden(tool.name, env)) };
  });
}
