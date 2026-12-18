---
"briansjobsearch-mcp": patch
---

Release readiness from the pre-publication review:

- **Package contents:** the npm package now ships `dist/src`, the catalog data and the notices, and no longer includes 80 test files and 13 maintenance scripts. It drops from 202 files to 109. The build now empties `dist` first, so deleted sources leave nothing behind, and it no longer needs `chmod`. A new `check:package` check, also run in CI, fails on any unexpected or missing file.
- **Release workflow:**
  - `actions/checkout` and `actions/setup-node` are pinned to commit SHAs in every workflow, and npm is pinned to 11.21.3 for publishing.
  - npm and the MCP Registry are published to only after a confirmed absence: an empty `npm view` or E404 for npm, HTTP 404 for the registry. A lookup that fails stops the job instead of publishing.
- **Docs:**
  - The npm config example pins the current version, and the release version sync keeps it current.
  - `server.json` states the real 2,000,000-byte result limit.
  - `render_report` shows `query` on the page.
  - Two broken README links are fixed.
  - `docs:check` now verifies versions, environment defaults, the variables `server.json` documents, and in-page links.
- **Catalog source:** `THIRD_PARTY_NOTICES.md` and the README cite the dataset bucket the catalog came from instead of the sample dataset, and note its successor has not been reviewed. Future catalog exports record the source file's SHA-256 and download date.
