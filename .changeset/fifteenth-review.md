---
"briansjobsearch-mcp": patch
---

Fix an end-user review's findings in 0.4.24:

- verify_jobs warns when its limit cut live postings, and `bjs help` lists verify's options, `--limit` included.
- A remote role posted once per city merges only across cities of one country, so a role posted separately for "Americas" and "Europe" keeps both rows.
- "KSA" is read as Saudi Arabia, so a United States or United Kingdom search leaves it out.
- Ashby's Cribl board is named "Cribl" in the catalog rather than "Company name", and a placeholder name recorded for any board is never shown as the employer.
- `bjs page` says why a page that listed postings returned none, `bjs report` refuses a `--window` the report doesn't offer, and `bjs --version` prints the version.

Fix a command-line test's findings in 0.4.24:

- Lever pay shows the currency and period Lever states ("£72,400 - £108,600 per year") rather than a dollar sign on every range, and a missing or zero end is no longer shown. Pay figures are formatted the same way whatever the computer's language.
- The sweep summary counts boards that were refused or unreadable apart from those read, and Ctrl-C during `bjs sweep` says how far it got and which `--offset` resumes it.
- The location filter knows about 60 more countries and their capitals, and reads "Lebanon, PA" or "Mexico, NY" as a US town.
- A language-course allowance or an empty Recruitee pay field is no longer shown as pay, and a posting with no pay has `salary: null` rather than an empty string.
- Personio descriptions decode "&amp;".
- `bjs catalog --country` accepts "US" or "usa".
- `bjs report` names a missing, unreadable or job-less input and warns on an empty one.
- "Software Engineer" matches "Software Engineering Intern" and "Software Engineering Lead", but not a manager.
- The help says that `--keywords` widens results, and that `--seniority` ranks rather than filters.
