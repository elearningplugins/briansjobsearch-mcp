# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- README install section: private-repo clone + build is the only working path
  today; MCP config examples lead with direct `node` path (byte-clean stdout);
  `npm start --silent` documented as a Cursor convenience alternative; note
  that `server.json` describes an unpublished npm package.
- MCP stdio server exits quietly on `EPIPE` when the host closes its pipe.
- Release steps moved from `RELEASING.md` into `CONTRIBUTING.md`.
- Runtime-data docs: document both JSONL persistence files and `BJS_FAMILY_MEMORY=off`.
- MCP tool annotations: `render_report` is a local, non-destructive side effect
  (creates a new HTML file); tools that start sweeps or persist learned boards
  use `readOnlyHint: false` with `destructiveHint: false` so clients do not
  treat them as destructive writes.

### Added

- Tier 3 distribution metadata: `server.json`, `SECURITY.md`, `RELEASING.md`,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub templates, Dependabot.
- Tier 2 prep: `SweepStore` wiring, `registerTools()` extraction, OAuth scope and
  data-retention docs.
- MCP `outputSchema` + `structuredContent` on all 16 tools (0.4.0).

## [0.2.0] - 2026-08-30

### Security

- Centralized SSRF guards (`safeUrl`) on outbound fetches; redirect targets
  re-validated in `httpFetch`.
- `render_report` path sandbox under `BJS_REPORT_DIR` (or system temp); traversal
  and symlink escapes rejected; `BJS_REPORT_ALLOW_ARBITRARY=1` opts into explicit
  paths.
- Per-tool rate limits and a 2MB default cap on tool result JSON.
- MCP stdio mode disables browser-based search backends (Chrome CDP, OpenSERP)
  for `find_jobs`.

### Changed

- `sweep_results` returns `isError: true` for unknown, missing, and expired sweep
  IDs.
- Sweep IDs are full UUIDv4; completed sweeps expire after 24h (`BJS_SWEEP_TTL_MS`).
- Server version read from `package.json` instead of a hardcoded string.
- All 16 tools advertise MCP annotations (`readOnlyHint`, `destructiveHint`,
  `openWorldHint`).
- Long-running tools use a shared `guarded()` wrapper (rate limits, errors,
  optional progress, cancellation via client abort signal).

### Fixed

- README and server instructions no longer claim the process stores nothing;
  document sweep memory, report files, and learned boards.

[Unreleased]: https://github.com/elearningplugins/briansjobsearch-mcp/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/elearningplugins/briansjobsearch-mcp/releases/tag/v0.2.0
