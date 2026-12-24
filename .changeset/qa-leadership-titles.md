---
"briansjobsearch-mcp": patch
---

Leadership searches now find leadership postings. A role's small words are no longer required in a title, so "Director of Quality Assurance" matches "Director, Quality Assurance". A QA manager, director, head or VP search now widens to the other QA leadership titles ("Quality Assurance Manager", "Head of Quality Engineering", "VP of Quality Engineering" and others) instead of QA engineer and SDET postings, while "QA Lead" widens both ways. "Quality Engineering Manager" no longer widens into general engineering management. Workday boards are no longer cut off at 200 postings: they are read in full, up to an emergency ceiling of 10,000, within the run's time limit, and a board that refuses requests partway through is waited out and read on from the same page. A board read that the time limit cuts short now keeps the postings it already read, reported as partial, instead of losing them all.
