---
"briansjobsearch-mcp": patch
---

Fix what GitHub's first CodeQL scan found in the shipped code:

- Board and employer detection accepts a platform's own domain and its subdomains, never a look-alike such as "notgreenhouse.io".
- Search results are stripped of every tag and decoded once, so "&amp;lt;" stays "&lt;".
- Locations are read with their spaces squeezed, so a long run of spaces no longer takes seconds to parse.
- The board domains in the site scanner are escaped fully.
- The lint and test workflows declare read-only permissions.
