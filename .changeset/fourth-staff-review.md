---
"briansjobsearch-mcp": patch
---

Read every page of an ADP board and report a board ADP cuts short as read in part, instead of stopping at the first 20 postings and calling it complete. ADP verification now requires the record to be for the requisition asked about, and find_jobs confirms an ADP link the way verify_jobs does. A posting dated only to the day is left out of a window shorter than a day by expand_boards too, with a warning, as verify_jobs already did. Boards passed to expand_boards take the employer name the catalog records, and exclusions match that name. A padded source such as " ADP " now finds the employer in catalog_boards. On careers pages, postings that share an address get their own ids and are no longer merged before the role filter, and a posting two pages both state fills one slot. The README now gives ADP dates as to the day.
