---
"briansjobsearch-mcp": patch
---

Fix an end-user review's findings in 0.4.23:

- `bjs expand --location` works; the help named the flag, but the command refused it.
- A `location` search judges each place a posting lists, and reads a place in parentheses, so "Remote (Canada)" and "Remote Ireland; Remote, United Kingdom" are left out of a "United States" search. "Remote (US or Canada)" is kept. An arrangement in parentheses, as in "Austin, TX (Hybrid)", is not read as a place.
- A pay figure with a thousands group cut short ("$82,275 - $122,86 / year", an employer's typo) is kept as written instead of cut to "$122".
- verify_jobs reads a Teamtailor job on the employer's own careers domain from its feed, so a fully remote job is no longer marked not remote.
- A remote role posted once per city with the same pay on the same day is one row, with every city's link kept.
