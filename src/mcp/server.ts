import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { packageVersion } from "../version.js";
import { registerTools, SERVER_INSTRUCTIONS } from "./registerTools.js";
import { applyToolSurface } from "./toolSurface.js";

/** Most array elements and object members one tools/call may carry; well above a render_report of a few thousand jobs. */
export const MAX_TOOL_INPUT_ELEMENTS = 100_000;

/** Builds the MCP server with every tool registered; importing this starts nothing, unlike the executable in index.ts. */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "briansjobsearch-mcp", version: packageVersion() },
    {
      capabilities: { tools: {} },
      instructions: SERVER_INSTRUCTIONS,
      // Refused before the schema runs, so an oversized call cannot exhaust memory in validation (GHSA-46jr-4wx8-v453).
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
    },
  );
  registerTools(server);
  // Registration is the callable surface; this is the offered one. See toolSurface.
  applyToolSurface(server);
  return server;
}
