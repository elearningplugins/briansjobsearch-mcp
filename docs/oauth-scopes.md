# Historical design: OAuth scopes and data retention

The hosted-service proposal was cancelled as a product plan on 2026-09-14.
This document retains its historical scope sketch; no hosted implementation
or reserved scope contract is planned. Local stdio does not enforce OAuth scopes.

## Scope map

| Scope | Tools | Notes |
| --- | --- | --- |
| `jobs:plan` | `plan_search`, `list_sources`, `catalog_boards`, `refine_search` | No outbound ATS fetch |
| `jobs:read` | `expand_boards`, `verify_jobs`, `sweep_results` | ATS outbound reads |
| `jobs:search` | `find_jobs`, `vendor_search` | May bill search providers |
| `jobs:sweep` | `deep_sweep`, `cancel_sweep`, background sweeps from `plan_search` | Highest cost |
| `jobs:discover` | `scan_site`, `expand_career_page`, `discover_*` | Aggressive discovery |
| `reports:write` | `render_report` | Disk write + optional browser open |

Destructive or side-effecting tools require `reports:write` or explicit
step-up consent (MRTR) in hosted mode.

## Token rules (hosted)

- Access tokens are **audience-bound** to the MCP resource URL.
- No token passthrough from third-party OAuth providers.
- API keys (if offered) are server-issued, rotatable, and scoped the same way.

## References

- [MCP authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [docs/tier2-hosted-server.md](tier2-hosted-server.md)
