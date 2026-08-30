# OAuth scopes and data retention (Tier 2 prep)

Planned scopes for a **hosted** Brian's Job Search MCP service. Local stdio
does not enforce scopes today; names are reserved for Tier 2.

## Scope map

| Scope | Tools | Notes |
| --- | --- | --- |
| `jobs:plan` | `plan_search`, `list_sources`, `catalog_boards`, `refine_search` | No outbound ATS fetch |
| `jobs:read` | `expand_boards`, `verify_jobs`, `sweep_results` | ATS outbound reads |
| `jobs:search` | `find_jobs`, `vendor_search` | May bill search providers |
| `jobs:sweep` | `deep_sweep`, background sweeps from `plan_search` | Highest cost |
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
