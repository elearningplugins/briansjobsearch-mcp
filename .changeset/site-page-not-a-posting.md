---
"briansjobsearch-mcp": patch
---

A link that leads to a site page such as "Contact Us", "Sign In", "Careers" or "Page not found" is no longer returned as a confirmed job. `verify_jobs` and `find_jobs` keep the search's title, mark the link unconfirmed, and say which page it led to.
