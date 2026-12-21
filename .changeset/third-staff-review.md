---
"briansjobsearch-mcp": patch
---

`expand_career_page` checks each posting against the roles, its expiry date and the time window before grouping, so an old or expired requisition no longer hides a fresh one with the same title, and postings that share the page's link stay separate jobs. `limit: 0` now means no limit on `expand_career_page` and `discover_wellfound`, and a positive limit caps the whole reply across pages.

A "Job not found" message inside a script, template or comment no longer marks a live posting as closed. Wellfound results follow the same title rules as every other source, so "Product Manager" no longer returns "Product Marketing Manager".

A Workday board whose matching postings were not all checked within the detail budget is reported as read in part, and the sweep's catalog step says it was capped. `verify_jobs`, the platform indexes and career pages share the report's time window rule: a date with no time of day never counts in a window shorter than 24 hours. An empty `find_jobs` answer still reports how many web searches it did not run.
