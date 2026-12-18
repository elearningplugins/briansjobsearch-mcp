---
"briansjobsearch-mcp": patch
---

The installed `briansjobsearch-mcp` executable now starts. Before this fix, launching it through npm's bin link exited silently without initializing.

Every outbound request now connects only to public addresses, including detail pages and redirect hops. The exceptions are a SearXNG or OpenSERP endpoint you configure. Redirects never downgrade HTTPS to HTTP. A request carrying an API key or another credential header no longer follows a redirect to another origin. A 301, 302 or 303 after a POST is followed as a GET without the body.

`render_report` creates the report directory when it is missing. By default the directory is `briansjobsearch-reports` in the system temp directory. Reports are written owner-only. Each default file name gets a random suffix, so two reports no longer collide. An existing file is never overwritten, and a link at the path or in a folder on it is refused. Only `.html` files are written. Apply and sponsor links must be absolute http(s) URLs. On Windows the report opens through `explorer.exe` instead of `cmd`, and a failure to open is reported instead of being treated as success.
