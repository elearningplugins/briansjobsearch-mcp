---
"briansjobsearch-mcp": patch
---

`sweep_results` takes `summary_only: true` for a progress check that returns counts and a suggested next poll instead of jobs, warnings and the filter contract, and leaves the caller's cursor and revision unchanged. Polling instructions now use it between detailed reads.
