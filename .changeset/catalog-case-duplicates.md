---
"briansjobsearch-mcp": patch
---

The shipped board list no longer holds the same board twice in different capitals, such as Workday's `adtran.wd3/adtran` and `adtran.wd3/ADTRAN`: 1,393 such rows are removed (198,575 to 197,182 boards), mostly Workday and SmartRecruiters, so sweeps stop reading those boards twice. Where the two rows differed, the kept row takes the other's name, industry or country if its own was blank. The board refresh now matches boards in any capitals too, so a registry that recases its tokens no longer adds boards the list already has.
