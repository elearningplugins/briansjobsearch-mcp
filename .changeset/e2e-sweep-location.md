---
"briansjobsearch-mcp": patch
---

A sweep with a `location`, or a `catalog_country` when no location is given, now leaves out jobs stated to be in another country, as `find_jobs` already did; a US sweep no longer opens with jobs in Bengaluru and Vietnam. Jobs with no location, or remote with no country, are kept, and the sweep says how many it left out. The filter contract lists `location` as applied.
