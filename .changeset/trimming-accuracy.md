---
"briansjobsearch-mcp": patch
---

A `find_jobs` answer trimmed to `BJS_MAX_TOOL_RESULT_BYTES` now recomputes `returned`, `unverified_live`, `unverified_urls` and the unverified-link warning from the jobs it keeps, and its notice suggests raising the limit or narrowing the search rather than lowering `limit`. A larger cap never fails where a smaller one fitted. A trimmed plan keeps one search and one board-discovery query until every optional field is gone. `sweep_results` cuts warnings before jobs at every page size. The socket tests reject when a sandbox refuses to bind, instead of hanging.
