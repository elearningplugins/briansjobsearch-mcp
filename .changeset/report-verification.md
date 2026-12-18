---
"briansjobsearch-mcp": patch
---

Reports now show what was and was not verified. `verify_jobs` sets `link_status` on every job it returns (`confirmed`, `unconfirmed` when the host refused the liveness check, `unchecked` when checking was off). `render_report` marks those links and states how many were not confirmed. A sweep that failed or ended with a capped or failed leg gets a coverage notice. A `sweep_id` the server does not hold is refused instead of being treated as finished. Sweep reconciliation keeps each job's link status.
