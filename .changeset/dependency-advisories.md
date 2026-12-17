---
"briansjobsearch-mcp": patch
---

Updated the MCP SDK to 1.32.3, Zod to 4.6.7 and undici to 7.30.5, and refreshed affected transitive packages. `npm audit --omit=dev` now reports no advisories. The server refuses any tool call whose arguments hold more than 100,000 array elements and object members, before schema validation runs. `catalog_boards` now reports `limit: 0` when no limit applies; it used to report `Infinity`, which is not valid JSON. CI runs the production audit on every pull request and weekly.
