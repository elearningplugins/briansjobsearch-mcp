---
"briansjobsearch-mcp": patch
---

Searches now find a role's leads, managers and heads: "QA Engineer" finds "Head of QA Engineering", "QA Lead", "QA Manager" and "Director of Quality Engineering", and the same holds for software, DevOps, data, product and design searches. "Engineering" and "Testing" in a title count as "Engineer" and "Test", the QA family gains tester, analyst, specialist and architect titles, and widening a QA list twice no longer reaches general software titles. Pass `exclude: ["Manager", "Director", "Head of", "VP"]` to leave leadership postings out.
