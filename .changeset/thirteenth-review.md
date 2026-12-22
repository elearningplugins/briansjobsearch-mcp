---
"briansjobsearch-mcp": patch
---

Fix an end-user review's smaller findings:

- An hourly range followed by a "Perks:" or "Benefits:" heading is kept as pay ("$30-50/hour Perks: …").
- A figure spent on something ("$75 per month for wellness", "$75 per month for your phone") or paid as a referral, signing or relocation bonus is no longer read as pay.
- verify_jobs reads Jobvite's "TDS Gift Cards is looking for Senior Software Engineer (Remote)." share title as the role "Senior Software Engineer (Remote)" at "TDS Gift Cards".
- Workday's "Posted Today" is dated on this computer's own calendar, so on a US evening it no longer reads as tomorrow. A day stated without a time counts as today on either calendar, UTC or local, so no window loses a job it kept before. The report gives estimated dates in days, never minutes.
- expand_boards and `bjs expand` take `location`, such as "United States", and leave out postings stated to be in another country, as find_jobs does. Postings that name no country are kept.
