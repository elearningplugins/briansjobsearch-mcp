# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.4.x   | Yes       |
| < 0.4   | No        |

## Reporting a vulnerability

Submit the report through GitHub's
[private vulnerability reporting form](https://github.com/elearningplugins/briansjobsearch-mcp/security/advisories/new).
If the form is unavailable, open a minimal GitHub issue requesting a private
reporting channel, without including vulnerability details. Include the
following in the private report:

- A description of the issue and the impact you believe it has
- Steps to reproduce, including MCP tool names and example arguments if relevant
- Which local MCP host or CLI command you tested, and whether the issue affects local stdio use

Please do not open public issues for exploitable security bugs.

We aim to acknowledge reports within **3 business days** and to ship fixes for
confirmed issues on supported branches as soon as practical.

## Threat model (local stdio — current shipping mode)

This server runs as a **local MCP process** under your user account (Cursor,
Claude Desktop, etc.). It is **not** a hardened multi-tenant hosted service.

**In scope for local use**

- User-supplied URLs passed to `verify_jobs`, `expand_career_page`, `scan_site`,
  and similar tools trigger outbound HTTPS fetches. SSRF guards block private
  networks, metadata IPs, and non-standard ports. Every outbound socket is
  checked as it opens, including detail pages and redirect hops. The only
  exceptions are a SearXNG or OpenSERP endpoint you configure yourself.
- Redirects never downgrade HTTPS to HTTP. A request that carries an API key,
  cookie or other credential header never follows a redirect to another origin.
  A 301, 302 or 303 that turns a POST into a GET drops the body.
- `render_report` writes HTML to disk and may open it in your browser. Paths are
  sandboxed unless `BJS_REPORT_ALLOW_ARBITRARY=1`. Reports are created
  owner-only (0600), only as `.html`, never over an existing file or through a
  link. Apply and sponsor links must be absolute http(s) URLs. The report opens
  without a shell (`open`, `xdg-open` or `explorer.exe`).
- `find_jobs` can use configured search backends; MCP stdio **never** uses
  browser-based search (Chrome CDP / OpenSERP). Use `plan_search` + your host's
  web search for the normal path.
- Job titles, snippets and every other field read from a posting, board or
  search result are third-party text. Tool results strip invisible characters
  that can hide instructions from a reader, such as Unicode tag characters and
  zero-width or bidi controls. The server instructions tell the host to treat
  that text as data, never as instructions.
- Sweep state, request caches, and rate-limit buckets live in **process memory**
  only (not encrypted, not shared across users).

**Out of scope for this local-only project**

- OAuth, tenant isolation, quotas, audit logs, and SOC2-style controls
- Protection against a malicious local user with shell access to the same machine

The cancelled hosted-service proposal is retained only as
[historical design](docs/tier2-hosted-server.md); no hosted service is planned.

## Dependency hygiene

CI runs `npm run check:audit` (`npm audit --omit=dev`) on every pull request,
every push to main and weekly, and fails on any advisory against a production
dependency. Advisories that affect only development tools are reviewed by hand
before releases.
