---
"briansjobsearch-mcp": patch
---

isolved boards return their jobs again: they are read through the ApplicantPro feed they share, with titles, posting days and pay, instead of a sitemap that gave every posting an empty title so none could match. UltiPro boards that exist only on recruiting.ultipro.com are now read there, and boards with more than 100 postings are read to the end. Board links no longer turn a locale or routing segment into a company (`ats.rippling.com/en-GB/<company>`, `jobs.jobvite.com/careers/<company>`, SmartRecruiters one-click links), placeholders such as `{slug}` and `...` are not boards, and the Hacker News and Bluesky board finders accept a SmartRecruiters name only when it lists a posting.
