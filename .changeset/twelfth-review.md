---
"briansjobsearch-mcp": patch
---

Fix an end-user full-sweep review's findings.

- Teamtailor's "hybrid" and "onsite" postings no longer count as remote, and "fully" is remote.
- A pay range followed by a bonus ("$84,640 - $105,800 Target Bonus Percentage 12.5%") is kept as pay again.
- verify_jobs now reads Personio, BambooHR, Trakstar, Breezy, Teamtailor and Paylocity postings from their board's own feed, as expand_boards does. It no longer swaps titles and companies, marks remote jobs not remote, or loses their dates.
- A cancelled sweep counts boards refused with HTTP 429 as unread, notes that pay was not checked, and stops retrying refused boards after 20 minutes.
- Workday /details/ links are read from Workday's own data, so a hybrid job is no longer shown as remote. A Workday job left out of a remote-only search because its page could not be read is now named in a warning.
- Smaller fixes:
  - Paylocity jobs name their employer.
  - Trakstar no longer reads "anywhere" in boilerplate as remote.
  - A currency code written before the dollar sign ("COP$", "MX$", "R$") stays with the pay.
  - Personio titles decode "&amp;".
  - A Workable posting found both on Workable's index and on the employer's board is one row.
  - A full sweep searches every widened title on SmartRecruiters and Workable.
  - The report says "no salary found" and labels its "All" option "All dated" when undated jobs are listed apart.
