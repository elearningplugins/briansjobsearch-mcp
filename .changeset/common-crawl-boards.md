---
"briansjobsearch-mcp": patch
---

The shipped catalog grows from 126,832 boards to 180,275. The 53,443 new boards were found in Common Crawl's URL index for 2025 and 2026, plus a small number from job-title searches, and each one answered a request to its own ATS before it was added: Join 15,548, Paylocity 7,686, ADP 4,113, BambooHR 3,047, Teamtailor 2,416, Recruitee 2,156, JazzHR 2,080, Workday 2,020, Breezy 1,756, Dayforce 1,731, Workable 1,572 and more across 26 platforms. The weekly catalog refresh now reads each new Common Crawl crawl as it is published (`npm run catalog:export -- --common-crawl latest`) and adds the boards in it that answer. `catalog:promote` takes `--credit` to record the sources a contribution came from. Workday URLs no longer read a lowercase or bare locale (`/en-us/careers`, `/es/AES_MCAC`), Workday's own `/wday/cxs/` API path, or a crawled `robots.txt` as the board's site.
