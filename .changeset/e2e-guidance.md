---
"briansjobsearch-mcp": patch
---

`render_report` renders a whole sweep from its `sweep_id` alone, straight from memory and at the sweep's own window, so a large sweep no longer has to be resent in one call that can close the connection. A finished sweep now says to call `verify_jobs` with its own `freshness_hours`, since the 24-hour default rejected most of a week-long sweep, and to report the whole sweep by id. Starting or offering a sweep says roughly how long it takes. During the pay pass, progress says no more jobs will be added and the jobs can be used now, and the board count reads "attempted" because some boards cannot be read. A sweep plan no longer tells the assistant to run a catalog step or to stop at 25 jobs. The server now starts a sweep right away when the user asks for one or for every job. The README no longer claims JazzHR dates are to the minute (they are to the day) or that unchecked links are marked.
