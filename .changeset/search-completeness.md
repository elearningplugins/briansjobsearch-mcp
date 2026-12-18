---
"briansjobsearch-mcp": patch
---

`find_jobs` now groups rows the same way, link verdict included, when deciding whether to keep checking, whether it fell short, and what it returns, so same-label postings with mixed verdicts no longer trigger a false shortfall. "No live postings matched" now appears only when every candidate was checked. A JOIN page whose body fails mid-stream keeps the pages already read. A page that repeats an earlier one, or comes back empty after the first page, marks the board as partly read. Partial coverage is now structured end to end: `sweep_results.meta.boards_partial`, and the output schemas declare `expand_boards` `meta.boards_partial` and `find_jobs` `meta.catalog.boards_partial` and `stopped_by`.
