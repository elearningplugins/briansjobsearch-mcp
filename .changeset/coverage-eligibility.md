---
"briansjobsearch-mcp": patch
---

A JOIN board keeps the pages it read when a later page fails after its retries, answers 429 or 503, or comes back empty before the stated last page, and reports the board as partly read; one malformed posting date no longer discards the whole board. Partly read boards are now carried through a sweep as `meta.boards_partial`, mark the catalog leg `capped`, and reach the report's coverage note. Rippling spends its date lookups on listings matched by keyword as well as title, and an excluded or wrong-arrangement posting is no longer counted as lost to the date limit. A budgeted sweep that read its whole slice no longer reports that its budget ran out, and one that stopped early for enough jobs says so (`meta.stopped_by`).
