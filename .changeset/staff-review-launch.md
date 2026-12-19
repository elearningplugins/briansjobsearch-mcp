---
"briansjobsearch-mcp": patch
---

`plan_search` no longer starts a full sweep unless you pass `full_sweep: true`. The plan says how many boards a sweep would read, and `cancel_sweep` is now listed by default.

A posting takes its date only from markup that describes that posting, not from another job on the same page. A sign-in screen, a challenge page or an empty careers page no longer counts as a confirmed job. Dayforce links show the real job title instead of "Apply | Dayforce Jobs".

`find_jobs` limits web searching to 20 seconds and runs its other sources at the same time, so a default search finishes before common client timeouts. It says which searches it did not reach. Web results now follow the same title rules as board reads, so "Product Manager" no longer returns "Product Marketing Manager".

Workday boards are read up to 200 postings instead of stopping at 40, and a longer board is reported as read in part. With a remote filter, same-title Workday jobs are checked one by one before they are grouped.

A date known only to the day is now returned as a day, such as `2026-12-19`, and reports show "today" or "3d ago" instead of minutes or hours.

Requests for the same search share one running sweep, even when one spells out the defaults.
