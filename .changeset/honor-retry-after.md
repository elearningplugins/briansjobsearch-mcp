---
"briansjobsearch-mcp": patch
---

A 429's `Retry-After` header, in seconds or as a date, now sets how long a host is left alone (up to 10 minutes, `BJS_HOST_RETRY_AFTER_MAX_MS`), and a later refusal never shortens a pause already set. When the pause is longer than a request will wait, the board is deferred to the sweep's retry rounds straight away instead of retrying early, and those rounds take refused boards platform by platform in turn.
