---
"briansjobsearch-mcp": patch
---

Looking up a company by name now uses boards the company dataset pairs with that name on platforms the lookup cannot probe, such as Workday and UltiPro, instead of trying guessed addresses on Greenhouse, Lever, Ashby, Workable, BambooHR and Zoho first. "Guidehouse" used to land on an empty guessed Workable board; it now reads its Workday board. Boards the list holds on the probeable platforms are still checked, so a company on both is read on both.
