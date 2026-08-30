# Contributing

Thanks for helping improve Brian's Job Search MCP. This project ships as a
local stdio server today; hosted HTTP is tracked separately in
[docs/tier2-hosted-server.md](docs/tier2-hosted-server.md).

## Setup

Requires Node.js 20+.

```bash
git clone https://github.com/elearningplugins/briansjobsearch-mcp
cd briansjobsearch-mcp
npm ci
npm test
```

## Making changes

1. Open an issue or comment on an existing one before large features.
2. Branch from `main` (or the active release branch named in the open PR).
3. Keep diffs focused — match surrounding style and naming.
4. Add or update tests when behavior changes.
5. Run `npm test` before opening a PR.

## Tests

```bash
npm test                    # full suite
npm run test:catalog        # catalog only
npm run test:mutation:file  # Stryker on files you changed
```

Mutation testing is local and slow; CI runs the unit suite only.

## Security fixes

Do **not** open public issues for exploitable bugs. See [SECURITY.md](SECURITY.md).

Security PRs should include a regression test when practical (especially SSRF,
path traversal, and tool error semantics).

## Pull requests

- Describe the user-visible behavior change and link the issue.
- Note test evidence (`npm test` output or targeted suite).
- For MCP tool changes, mention whether `outputSchema` / descriptions changed.
- Maintainers may ask for a CHANGELOG entry under `[Unreleased]`.

## Releases

Maintainers follow [RELEASING.md](RELEASING.md). Contributors do not need to
publish to npm or the MCP Registry.

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Report
conduct concerns to the maintainers via GitHub or the security contact in
SECURITY.md.
