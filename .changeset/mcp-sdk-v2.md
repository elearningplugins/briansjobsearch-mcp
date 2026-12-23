---
"briansjobsearch-mcp": minor
---

Move to the MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.6.0). The server now answers clients on the 2026-07-28 protocol as well as 2025-era ones, through the SDK's `serveStdio`. An install pulls in 5 dependency packages instead of 96, since the v1 SDK's HTTP and client code (Express, Hono, jose and others) is gone; the stdio server never loaded it. Hidden tools are now filtered from the listing through the SDK's public middleware rather than a private field. The tools, their inputs and their results are unchanged. Tool schemas now declare JSON Schema 2020-12, and the listing no longer carries `execution.taskSupport`, which v2 removed.
