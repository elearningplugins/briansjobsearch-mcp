---
"briansjobsearch-mcp": patch
---

A sweep with a `location`, or a `catalog_country` when no location is given, now leaves out jobs stated to be in another country, as `find_jobs` already did; a US sweep no longer opens with jobs in Bengaluru and Vietnam. Jobs with no location, or remote with no country, are kept, and the sweep says how many it left out. A location that names no place, such as "Remote", filters by the country instead, and "Remote, US" filters by the US. US places such as "Chicago, Chicago, IL", "US, Boston, MA" and "Remote (United States | Canada)" are no longer read as abroad, while "Calgary, AB, CA" and "Poland | Remote" still are. The filter contract lists `location` as applied.
