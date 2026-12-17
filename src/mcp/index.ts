#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { log } from "../log.js";
import { packageVersion } from "../version.js";
import { registerTools, SERVER_INSTRUCTIONS } from "./registerTools.js";
import { applyToolSurface } from "./toolSurface.js";

// A closed pipe (client disconnected, or `| head`) is not worth a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

/** Most array elements and object members one tools/call may carry; well above a render_report of a few thousand jobs. */
export const MAX_TOOL_INPUT_ELEMENTS = 100_000;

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

async function main() {
  // MCP hosts should not hijack a local debug Chrome (e.g. extension dev :9333).
  process.env.BJS_MCP_STDIO = "1";
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info("briansjobsearch-mcp ready on stdio");
}

const invokedDirectly = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  main().catch((error) => {
    log.error("fatal", String(error));
    process.exit(1);
  });
}
