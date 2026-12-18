---
"briansjobsearch-mcp": patch
---

The report's link summary now counts every job its cards mark as not confirmed, including jobs with no `link_status`, and the "link unconfirmed" tooltip names a title-only redirect as well as a refused check. A board refresh now merges its records into `board-refresh.json` under the shared lock, keeping the newest record per source, so two sessions refreshing at once no longer erase each other's runs. The README now describes queued learned-board lines as best effort.
