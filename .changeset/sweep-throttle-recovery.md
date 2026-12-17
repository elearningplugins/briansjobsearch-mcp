---
"briansjobsearch-mcp": patch
---

Exhaustive sweeps now retry boards that returned HTTP 429, one page at a time. They wait 60 seconds before the first retry and 120 seconds before the second by default. Set `BJS_SWEEP_RETRY_PAUSE_MS` to change the first delay. The second is twice as long. Budgeted sweeps skip these retries.

Results include postings from recovered boards. For each platform, `meta.throttle_recovered` counts boards that answered on retry and `meta.throttled` counts boards still rate-limited. Recruitee and Personio boards now share cooldowns and concurrency limits across subdomains of each service domain.
