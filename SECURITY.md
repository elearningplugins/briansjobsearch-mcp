# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.2.x   | Yes       |
| < 0.2   | No        |

## Reporting a vulnerability

Email **security@briansjobsearch.com** (or open a private
[GitHub security advisory](https://github.com/elearningplugins/briansjobsearch-mcp/security/advisories/new)
if enabled) with:

- A description of the issue and the impact you believe it has
- Steps to reproduce, including MCP tool names and example arguments if relevant
- Whether you believe it affects local stdio only, or a future hosted deployment

Please do not open public issues for exploitable security bugs.

We aim to acknowledge reports within **3 business days** and to ship fixes for
confirmed issues on supported branches as soon as practical.

## Threat model (local stdio — current shipping mode)

This server runs as a **local MCP process** under your user account (Cursor,
Claude Desktop, etc.). It is **not** a hardened multi-tenant hosted service.

**In scope for local use**

- User-supplied URLs passed to `verify_jobs`, `expand_career_page`, `scan_site`,
  and similar tools trigger outbound HTTPS fetches. SSRF guards block private
  networks, metadata IPs, and non-standard ports.
- `render_report` writes HTML to disk and may open it in your browser. Paths are
  sandboxed unless `BJS_REPORT_ALLOW_ARBITRARY=1`.
- `find_jobs` can use configured search backends; MCP stdio **never** uses
  browser-based search (Chrome CDP / OpenSERP). Use `plan_search` + your host's
  web search for the normal path.
- Sweep state, request caches, and rate-limit buckets live in **process memory**
  only (not encrypted, not shared across users).

**Out of scope until a hosted Tier 2 product ships**

- OAuth, tenant isolation, quotas, audit logs, and SOC2-style controls
- Protection against a malicious local user with shell access to the same machine

See [docs/tier2-hosted-server.md](docs/tier2-hosted-server.md) for the planned
hosted deployment requirements.

## Dependency hygiene

Run `npm audit --omit=dev` before releases. CI runs the unit suite on every PR;
release maintainers should review audit output manually until an audit gate is
added to CI.
