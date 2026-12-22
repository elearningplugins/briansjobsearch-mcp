---
"briansjobsearch-mcp": patch
---

Fix an end-user review's smaller findings:

- An hourly range followed by a "Perks:" or "Benefits:" heading is kept as pay ("$30-50/hour Perks: …").
- A figure spent on something ("$75 per month for wellness", "$75 per month for your phone") or paid as a referral, signing or relocation bonus is no longer read as pay.
- verify_jobs reads Jobvite's "TDS Gift Cards is looking for Senior Software Engineer (Remote)." share title as the role "Senior Software Engineer (Remote)" at "TDS Gift Cards".
