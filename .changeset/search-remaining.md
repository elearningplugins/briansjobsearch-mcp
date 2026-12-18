---
"briansjobsearch-mcp": patch
---

The rest of the search fixes from the pre-publication review:

- **Plan size:** `plan_search` caps a plan at 60 precise searches and 40 discovery sweeps. The cut drops lower-ranked platforms rather than whole titles, and `omitted_searches` and `omitted_discovery` say what was left out. A 12-role plan used to reach 2.7 MB and fail the 2 MB result limit after its sweep had already started.
- **Sweep starts:** new sweeps share one start limit whichever tool starts them: three in quick succession, then one a minute (`BJS_SWEEP_START_BURST`). A request matching a running sweep still joins it. When `plan_search` is refused a sweep, it still returns the plan with the reason.
- **Slice size:** `plan_search` reports `sweep_slice` before the sweep starts: how many boards it will read, and how many are in it only because they have no recorded country or industry. `catalog_include_unclassified: false` gives a strict slice.
- **Late updates:** `sweep_results` returns a `revision`. Passing it back as `since_revision` returns `revised` jobs and `retired` slots for jobs already delivered, such as pay found by the final pass or two rows merged into one. A finished sweep tells clients that polled without it to re-read from 0. `render_report` with a `sweep_id` uses the sweep's final copy of each job.
- **Pacing:** waits after a search engine challenge end when the caller's deadline or cancellation does. When the first queries are challenged before anything succeeds, the search is abandoned without first sitting out a five-minute pause.
