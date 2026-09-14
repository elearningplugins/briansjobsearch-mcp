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
