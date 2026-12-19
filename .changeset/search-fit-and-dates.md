---
"briansjobsearch-mcp": patch
---

`verify_jobs` keeps the posting date and location SmartRecruiters states. `find_jobs` ranks the requested location, titles and seniority first, leaves out postings in another country, and reads an undated posting's own page for its date before returning it.
