---
"briansjobsearch-mcp": patch
---

Fix the eighth staff review's findings. Jobvite, BambooHR and Pinpoint reads are cached per role, so a search for one role is never answered from a read shaped for another. Widening keeps every role the caller wrote, so "Intern", "看護師" and "C# Developer" are no longer dropped, and a search can no longer end up with no title filter at all. A Workable date written as midnight is kept as a day, and a Workday date read from the detail page meets the same day rule as the board's own, so neither can pass a window under 24 hours. A Jobvite posting whose own page answers 404 or 410 is left out. The bounded catalog leg of find_jobs widens titles at the caller's breadth, so a QA search reaches SDET there too. Lever EU postings are verified on Lever's EU API instead of being declared closed, and EU boards are read and resolved there too. The README no longer says full sweeps ignore `role_breadth`.
