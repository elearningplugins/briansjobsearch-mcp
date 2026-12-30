---
"briansjobsearch-mcp": patch
---

Looking up a company by name now uses boards the company dataset pairs with that name on platforms the lookup cannot probe, such as Workday and UltiPro, instead of trying guessed addresses on Greenhouse, Lever, Ashby, Workable, BambooHR and Zoho first. "Guidehouse" used to land on an empty guessed Workable board; it now reads its Workday board. Boards the list holds on the probeable platforms are still checked, so a company on both is read on both. Such a board is used only when its listed name is the company's own: the list folds accents, so "Dürr Group" is not handed Dörr Group's board. A listed board whose address is the name's first word is still checked beside them, and kept when the board's own name confirms it.

The same name check now applies to listed boards on the probeable platforms, so "Cubic" no longer takes Cubic³'s Ashby board. When one name's listed boards disagree on industry or country, as "AD Solutions" does for a German biogas firm and a US office supplier, every board is still read and `expand_boards` warns that they may be different employers, naming each so the right one can be passed in `boards`.
