---
"briansjobsearch-mcp": patch
---

Fix an end-user review's findings in 0.4.24:

- verify_jobs warns when its limit cut live postings, and `bjs help` lists verify's options, `--limit` included.
- A remote role posted once per city merges only across cities of one country, so a role posted separately for "Americas" and "Europe" keeps both rows.
- "KSA" is read as Saudi Arabia, so a United States or United Kingdom search leaves it out.
- Ashby's Cribl board is named "Cribl" in the catalog rather than "Company name", and a placeholder name recorded for any board is never shown as the employer.
- `bjs page` says why a page that listed postings returned none, `bjs report` refuses a `--window` the report doesn't offer, and `bjs --version` prints the version.
