---
"briansjobsearch-mcp": patch
---

A sweep can now list the boards it had no full read of, with the reason for each: could not be read, read only in part, still refused with HTTP 429, or never asked. Its warnings only counted them and were cut off on a large sweep. `render_report` with the sweep's `sweep_id` saves them as a CSV beside the report, with each board's platform, token, company name and link, or run `bjs sweep --skipped boards.csv` on the command line. `sweep_results` reports the count as `meta.boards_skipped` and says how to save them, and stays read-only. Boards never asked because their host could not be confirmed public are listed too. A cancelled sweep's list covers the boards it reached and says so; a sweep that ended before keeping a list says it has none rather than that nothing was skipped.
