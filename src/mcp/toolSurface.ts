/**
 * Which tools a client is offered, as against which it may call.
 *
 * The audit in #59 counted sixteen tools and 71,163 bytes of `tools/list` —
 * about eighteen thousand tokens spent before a single search runs, on a
 * surface that mostly exposes this server's own call graph. Six of those tools
 * are internal legs of a search that now runs them on its own: the Wellfound
 * browse crawl, the two board-discovery sources, the cross-company index, and
 * the sweep that plan_search already starts. A caller does not need to
 * orchestrate them and, offered them, will sometimes orchestrate them badly.
 *
 * So they are hidden from the listing and stay callable. That distinction is
 * the whole design: removing a tool breaks whoever already calls it, and this
 * repository cannot see who does. A hidden tool is absent from `tools/list`,
 * answers exactly as it always did when called by name, and comes back into
 * the listing with BJS_ADVANCED_TOOLS=1 for anyone who wants to drive the legs
 * by hand.
 *
 * The SDK's own `enabled: false` is not this: it hides a tool *and* refuses to
 * call it, which is a removal with extra steps. So the listing is filtered
 * around the SDK's handler instead, leaving dispatch untouched.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, type ListToolsResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * Tools kept callable but off the default listing, with the reason each one is
 * no longer worth a client's context.
 */
export const HIDDEN_TOOLS: Record<string, string> = {
  discover_wellfound:
    "Runs automatically as the wellfound-roles leg of find_jobs and every sweep (#73).",
  discover_hacker_news:
    "Runs on the board-refresh cadence rather than per search (#75); its boards reach searches through the catalog.",
  discover_bluesky:
    "Runs on the board-refresh cadence rather than per search (#75); its boards reach searches through the catalog.",
  vendor_search:
    "Runs automatically as the cross-company index leg of find_jobs and every sweep.",
  deep_sweep:
    "plan_search starts the same sweep by default and returns its id; call this only to start a second one.",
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

/**
 * Filter `tools/list` without touching dispatch.
 *
 * Wraps the handler the SDK installed rather than replacing it, so the tool
 * definitions, schemas and annotations still come from the SDK's own
 * serialization and cannot drift from what it dispatches.
 */
export function applyToolSurface(server: McpServer, env = process.env): void {
  const inner = server.server;
  // The SDK keeps its handlers in a private map; reaching for it is the price
  // of filtering the listing without reimplementing it. If a future SDK moves
  // it, the guard below leaves every tool listed rather than losing them all.
  const handlers = (inner as unknown as {
    _requestHandlers?: Map<string, (request: unknown, extra: unknown) => Promise<unknown>>;
  })._requestHandlers;
  const existing = handlers?.get(ListToolsRequestSchema.shape.method.value);
  if (!existing) return;

  inner.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = (await existing(request, extra)) as ListToolsResult;
    return { ...result, tools: result.tools.filter((tool) => !isHidden(tool.name, env)) };
  });
}
