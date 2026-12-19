---
"briansjobsearch-mcp": patch
---

Job identity is read the way each platform writes its links, so two UltiPro openings on one board, or two Dayforce tenants or ADP customers sharing a number, are never mistaken for one job. A redirect to another employer's job no longer confirms the original link, and a canonical redirect that keeps the job's id is no longer called dead. A closure notice on a list page only closes the job whose listing it is in.

One unreadable date no longer discards a whole board. JOIN spends its date lookups on the jobs that match the search. `find_jobs` reports boards it found through search but could not read in full. Under a small response limit, `find_jobs` shortens warnings before dropping jobs, and `plan_search` keeps the reason a sweep did not start.

UltiPro postings can now be verified: `verify_jobs` reads the job from its page, and a posting that is gone, which UltiPro still answers with a working page, is rejected instead of confirmed. UltiPro board listings keep the place name when no city is given.
