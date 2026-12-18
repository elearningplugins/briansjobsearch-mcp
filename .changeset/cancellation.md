---
"briansjobsearch-mcp": patch
---

Cancellation now stops the work it cancels. A request's own signal is combined with the cancellation or deadline around it, so the vendor index's budget no longer lets a cancelled `find_jobs` keep querying, and the index stops scheduling queries once its caller is cancelled. The sweep's salary pass runs under the sweep's cancel signal, enriches copies rather than the jobs a poller already holds, and publishes pay only as revisions, so a cancelled sweep starts no further salary requests and its results stop changing. `plan_search` now fits its answer to `BJS_MAX_TOOL_RESULT_BYTES` by leaving out the lowest-priority searches, so the id of a sweep it started always reaches the caller; if even a minimal answer cannot fit, no sweep is started.
