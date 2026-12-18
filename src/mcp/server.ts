import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { packageVersion } from "../version.js";
import { registerTools, SERVER_INSTRUCTIONS } from "./registerTools.js";
import { applyToolSurface } from "./toolSurface.js";

/** Builds the MCP server with every tool registered; importing this starts nothing, unlike the executable in index.ts. */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "briansjobsearch-mcp", version: packageVersion() },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
  );
  registerTools(server);
  // Registration is the callable surface; this is the offered one. See toolSurface.
  applyToolSurface(server);
  return server;
}
