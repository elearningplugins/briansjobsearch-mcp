#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { log } from "../log.js";
import { createServer } from "./server.js";

// This file is only ever run, never imported, so it starts unconditionally: comparing import.meta.url with argv failed through npm's bin symlink and exited silently.

// A closed pipe (client disconnected, or `| head`) is not worth a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

async function main() {
  // MCP hosts should not hijack a local debug Chrome (e.g. extension dev :9333).
  process.env.BJS_MCP_STDIO = "1";
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info("briansjobsearch-mcp ready on stdio");
}

main().catch((error) => {
  log.error("fatal", String(error));
  process.exit(1);
});
