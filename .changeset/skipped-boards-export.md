---
"briansjobsearch-mcp": patch
---

A sweep can now list the boards it had no full read of, with the reason for each: could not be read, read only in part, or still refused with HTTP 429. Its warnings only counted them and were cut off on a large sweep. Call `sweep_results` with `export_skipped: true` after the sweep ends to save them as a CSV in the report folder, with each board's platform, token, company name and link, or run `bjs sweep --skipped boards.csv` on the command line. `sweep_results` reports the count as `meta.boards_skipped` and says how to export them.
