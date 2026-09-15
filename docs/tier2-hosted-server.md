# Historical design: hosted commercial MCP server

**Status: cancelled as a product plan, 2026-09-14 (#54).** No hosted service
is planned. Local stdio and local package distribution remain the supported
product. The proposal below is an August 2026 design snapshot, retained for
history; its SDK claims, protocol references, timelines, and milestones are
not current requirements or commitments.

## Gate: MCP TypeScript SDK v2

**Blocked on upstream:** Streamable HTTP and the MCP **2026-07-28** protocol
require `@modelcontextprotocol/sdk` **v2**. As of August 2026 the latest npm
release is **1.30.0** (stdio only in our integration).

Do **not** implement a bespoke HTTP transport against a draft spec. When v2
ships:

1. Bump the SDK and adopt the official Streamable HTTP server transport.
2. Run the MCP conformance / interop suite against our tool surface.
3. Cut a **0.5.0** (or agreed minor) with `transport: streamable-http` in
   `server.json`.

## Goals (8–16 week horizon after SDK gate)

| Area | Requirement |
| --- | --- |
| Transport | Streamable HTTP, single `/mcp` endpoint, session resumption |
| Auth | OAuth 2.1 (authorization code + PKCE), per-tenant API keys for automation |
| Tenancy | Tenant ID on every sweep, cache key, and rate-limit bucket |
| Storage | Redis or Postgres for sweeps (replace in-memory `Map` in `sweepJobs.ts`) |
| Quotas | Per-tenant daily tool calls, concurrent sweeps, egress bandwidth |
| Observability | OpenTelemetry traces + metrics; structured audit log for tool calls |
| Tasks | MRTR / long-running task extension for `deep_sweep` and catalog sweeps |
| Security | WAF, SSRF egress allowlist at network layer, secrets in KMS |

## Architecture sketch

```
                    ┌─────────────────┐
  MCP clients ─────►│  API gateway    │ OAuth 2.1, WAF, rate limits
                    └────────┬────────┘
                             │ Streamable HTTP (SDK v2)
                    ┌────────▼────────┐
                    │  bjs-mcp worker │ guarded() tools (shared with stdio)
                    └────────┬────────┘
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
         Redis/Postgres   object store   search providers
         (sweep state)    (reports)      (Brave, etc.)
```

**Code reuse:** `src/mcp/index.ts` tool handlers and `src/core/*` should stay
transport-agnostic. Tier 2 adds:

- `src/mcp/http.ts` — HTTP server bootstrap (thin wrapper around SDK transport)
- `src/mcp/auth/` — OAuth token validation, tenant context injection
- `src/core/sweepStore.ts` — interface + in-memory impl (today) + Redis impl (later)

## Work already done that Tier 2 builds on

- `guarded()` wrapper, rate limits, output size cap, SSRF, report sandbox
- Sweep TTL, abort signals, `lookupSweep` found/missing/expired semantics
- `BJS_MCP_STDIO` seam separating stdio policy from CLI browser search

## Sequencing (per issue #26)

1. Ship Tier 1 (0.2.0–0.4.0) on stdio.
2. Ship Tier 3 local distribution (npm + registry, no remote URL).
3. **Wait for SDK v2** → spike Streamable HTTP in a feature branch.
4. Implement tenant sweep store + OAuth → private beta.
5. Add `packages[].transport.type: streamable-http` and hosted `server.json` entry.

## Spikes (safe to do before SDK v2)

- [x] Define `SweepStore` interface and in-memory driver (`sweepStore.ts`, `inMemorySweepStore.ts`).
- [x] Extract MCP tool registration into `registerTools()` callable from stdio and future HTTP entrypoints.
- [x] Document OAuth scopes (`docs/oauth-scopes.md`) and tenant data retention (`docs/data-retention.md`).
- [ ] Docker image with non-root user, read-only root FS, writable `/tmp` for reports (deferred).

## Explicit non-goals for first hosted cut

- Browser/CDP search on the server (same ban as stdio; customers use host search + `expand_boards`).
- Arbitrary report paths (`BJS_REPORT_ALLOW_ARBITRARY` disabled in hosted config).
- Shared learned-boards file across tenants without encryption and ACLs.

## References

- [Issue #26 — MCP security & distribution tiers](https://github.com/elearningplugins/briansjobsearch-mcp/issues/26)
- [Planning gist](https://gist.github.com/elearningplugins/eab2099276c97dac6bff7cad8d6b0d7a)
- [MCP Registry quickstart](https://modelcontextprotocol.io/registry/quickstart)
