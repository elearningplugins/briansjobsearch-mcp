---
"briansjobsearch-mcp": patch
---

Tools refuse arguments they do not recognize, so a misspelled field such as `soruces` is an error rather than silently ignored. A `sources` list that is empty, has a blank entry, or names an unknown platform is also refused, instead of searching every platform.

`verify_jobs` reads ADP postings from the requisition record their page loads, so genuine ADP openings are confirmed with their title, place and day instead of rejected. ADP dates keep only the day, because ADP's time names no timezone and the same posting used to move by hours with the computer's clock. ADP's shared host no longer becomes the employer name "workforcenow".

Boards from the catalog carry the employer name it records, which replaces a missing name or one guessed from the board token. A Workday posting whose own page could not be read keeps the list's "Posted Today" date at low confidence, with a warning, because that day is counted from this computer's clock.

Report cards wrap long employer names, titles and pay on phones instead of running off the screen. Descriptions no longer show encoded apostrophes, and a blank part of an address no longer leaves a stray comma. `expand_career_page` says when it read postings that did not match, and `catalog_boards` points to `industry` or `allow_unfiltered` when it holds back the rest of a large platform.

Adds two SmartRecruiters boards to the catalog: ÖBB-Business Competence Center and Partners Group.
