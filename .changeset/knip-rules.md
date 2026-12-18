---
"briansjobsearch-mcp": patch
---

`npm run check:unused` now fails when Knip reports a configuration warning, such as an issue type in `rules` this Knip version no longer knows, and on Knip configuration hints. The `classMembers` rule, which Knip 6 ignores, is removed from `knip.jsonc`.
