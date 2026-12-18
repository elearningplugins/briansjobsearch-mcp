---
"briansjobsearch-mcp": patch
---

Posting identity is now scoped by the issuer: a Workday requisition such as `QA-Engineer_2026-101` is compared whole rather than by its year, IDs from different providers never match, and employer pages with different `gh_jid` values stay separate. `verify_jobs` therefore returns the fresh posting whichever order the links arrive in, and a pay revision only reaches its own posting. A redirect that changes a path posting ID now counts as closed, as a changed `gh_jid` already did. `find_jobs` keeps checking links in batches until `limit` rows are live or its check cap is reached, so `limit: 1` no longer reports nothing live while a live posting sits unchecked; when the cap stops it short, `meta.counts.not_checked` and a warning say so.
