---
"briansjobsearch-mcp": patch
---

A request that was waiting for its turn at a host now checks again for cancellation once its turn comes, so cancelling a sweep stops salary lookups that were already queued rather than letting them start. A `plan_search` whose `sources` name no searchable platform now plans no searches, instead of falling back to searches on every platform.
