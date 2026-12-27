---
"briansjobsearch-mcp": patch
---

The README now opens with what the server is for, finding jobs that Google, LinkedIn and Indeed haven't found yet, and installs from npm: one `npx -y briansjobsearch-mcp@latest` line for Claude Code, Claude Desktop, Cursor and other clients, and `npm install -g briansjobsearch-mcp` for the `bjs` command line. Cloning and building moved to a "Build from source" section for people changing the code. The npm package has a clearer description and search keywords (`mcp`, `mcp-server`, `job-search`, `greenhouse`, `lever`, `ashby`, `workday` and others), so it can be found on npm. The opening no longer promises checked apply links or says Google's date filter goes by crawl date, and the first CLI example drops undated postings so it lists only roles it can date to the last seven days.
