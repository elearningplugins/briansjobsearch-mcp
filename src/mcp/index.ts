#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { log } from "../log.js";
import { beginShutdown } from "../core/shutdown.js";
import { resetSweeps } from "../core/sweepJobs.js";
import { createServer } from "./server.js";

/** How long closing the transport may take before the process exits regardless. */
const SHUTDOWN_BOUND_MS = 2_000;

// This file is only ever run, never imported, so it starts unconditionally: comparing import.meta.url with argv failed through npm's bin symlink and exited silently.

// A closed pipe (client disconnected, or `| head`) is not worth a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

async function main() {
  // MCP hosts should not hijack a local debug Chrome (e.g. extension dev :9333).
  process.env.BJS_MCP_STDIO = "1";
  // serveStdio answers 2025-era clients (an initialize request) and 2026-07-28 ones from the same factory.
  const handle = serveStdio(createServer);

  // One path for every way the host can leave: end of input, a closed pipe or a signal. Without it a sweep kept fetching for a client that was gone.
  let stopping = false;
  const shutdown = (why: string) => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down", { why });
    beginShutdown(`the MCP client went away (${why})`);
    resetSweeps();
    setTimeout(() => process.exit(0), SHUTDOWN_BOUND_MS).unref();
    void handle
      .close()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.stdin.on("end", () => shutdown("stdin ended"));
  process.stdin.on("close", () => shutdown("stdin closed"));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => shutdown(sig));

  log.info("briansjobsearch-mcp ready on stdio");
}

main().catch((error) => {
  log.error("fatal", String(error));
  process.exit(1);
});
