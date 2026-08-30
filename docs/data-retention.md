# Data retention (local stdio and Tier 2 prep)

## Local stdio (current product)

| Data | Where | Retention |
| --- | --- | --- |
| Sweep state | Process memory | Until process exit, or **24h** after completion (`BJS_SWEEP_TTL_MS`) |
| Rate-limit buckets | Process memory | Process lifetime |
| HTML reports | `BJS_REPORT_DIR` or system temp | Until user deletes |
| Learned boards | `BJS_LEARNED_BOARDS` JSONL (`learned-boards.jsonl`) | Until user deletes or disables |
| Family memory | `BJS_FAMILY_MEMORY` JSONL (`matched-boards.jsonl`) | Until user deletes or disables |
| Logs | stderr / host capture | Host-dependent; not persisted by the server |

No resume or PII is sent to the MCP server by design — hosts pass search
parameters only.

## Hosted Tier 2 (planned)

| Data | Retention target |
| --- | --- |
| Sweep jobs + metadata | Tenant-configurable; default **7 days** after sweep completion |
| Audit log (tool name, tenant, timestamp, egress host) | **90 days** minimum for abuse response |
| OAuth tokens | Per authorization server policy; not stored in MCP worker |
| Reports | Object storage with **24h** default TTL unless tenant opts in |

Hosted mode will document export and deletion per tenant before launch.

## User controls (local)

Both JSONL files default to `~/.local/state/briansjobsearch/` (or
`$XDG_STATE_HOME/briansjobsearch/`). The off switches are independent.

- Disable learned boards: `BJS_LEARNED_BOARDS=off`
- Disable family memory: `BJS_FAMILY_MEMORY=off`
- Sandbox reports: set `BJS_REPORT_DIR` to a dedicated folder
- Restart the MCP process to clear sweep and rate-limit state
