---
"briansjobsearch-mcp": patch
---

CLI and Windows fixes from the pre-publication review:

- **Local search backends:** a CLI search no longer probes default local ports for a debug Chrome, OpenSERP or SearXNG. Each is used only when `BJS_CDP_ENDPOINT`, `BJS_OPENSERP_ENDPOINT` or `BJS_SEARXNG_ENDPOINT` is set, or when `BJS_SEARCH_PROVIDER` names it.
- **CLI arguments:**
  - Arguments are parsed once, so a switch such as `--json` never swallows the site or URL after it, and a flag's value is never read as a site.
  - Numbers are validated, and a malformed value or missing argument exits with status 2 instead of searching with `NaN`.
  - `expand` accepts `--companies`, `--boards source:token`, `--keywords`, `--remote` and `--no-remote`, as the catalog's miss message already suggested.
  - `sweep` accepts `--remote`/`--no-remote`, and `find` and `catalog` accept `--include-unclassified`.
- **Windows:** `npm test` runs through a Node script instead of POSIX environment assignments and shell globs. A Windows CI job installs, builds and tests the package, then runs the stdio handshake on the installed executable through npm's `.cmd` shim.
