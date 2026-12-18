---
"briansjobsearch-mcp": patch
---

A `find_jobs` answer over `BJS_MAX_TOOL_RESULT_BYTES` now leaves its lowest-ranked jobs off (counted in `meta.omitted_jobs`) and keeps the running sweep's id, rather than returning a bare size error while the sweep runs on unseen. A plan-only `plan_search` is trimmed to fit the same way. `sweep_results` lets warnings give way before jobs, so a warning-heavy sweep still pages, and it no longer blames or suggests skipping a job when only the fixed metadata is over the limit. A cancelled sweep's progress and timing no longer change after cancellation, its running legs end as `capped`, and its `next_step` says it was cancelled rather than finished.
