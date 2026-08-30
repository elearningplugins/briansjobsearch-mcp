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

CI also prunes development dependencies after the unit suite and smoke-tests
the already-built MCP server. This checks the production dependency boundary;
it does not remove Stryker or other test tooling from development installs.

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

Contributors do not need to publish to npm or the MCP Registry. Maintainers
follow the steps below when cutting a release.

This project ships as an **npm package** and (optionally) an **MCP Registry**
entry. Local stdio is the supported deployment today.

### Preconditions

1. Tier 1 security fixes for the target version are merged to `main`.
2. `npm test` passes locally.
3. `CHANGELOG.md` is updated with the version and date.
4. `package.json`, `server.json`, and `CHANGELOG` agree on the version number.
5. `npm audit --omit=dev` reviewed (no unmitigated critical issues).

### Version bump

```bash
npm version patch   # or minor / major
```

This updates `package.json` and creates a git tag. Then:

1. Edit `server.json` `"version"` and the npm package `version` field to match.
2. Commit if `server.json` changed after the tag step (or bump versions together
   before tagging).

### Publish to npm

```bash
npm ci
npm test
npm publish --access public
```

Do **not** publish until Tier 1 P0 for that version is on `main` (see issue #26).

While the GitHub repository is **private**, collaborators install from a clone
(see README). Do not publish [server.json](server.json) to the MCP Registry or
expect `npx briansjobsearch-mcp` to work until npm publish completes.

### MCP Registry (Tier 3)

After npm publish:

```bash
# Install mcp-publisher CLI per https://modelcontextprotocol.io/registry/quickstart
mcp-publisher validate server.json
mcp-publisher publish
```

Registry name must match `mcpName` in `package.json` and `"name"` in
`server.json` (`io.github.elearningplugins/briansjobsearch-mcp`).

### GitHub release

Create a release from the tag with notes copied from `CHANGELOG.md`.

### What not to automate yet

- Pushing to npm on every `main` commit (wait for explicit release tags).
- Registry publish before npm (registry metadata points at npm artifacts).
- Docker / hosted deploy (Tier 2).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Report
conduct concerns to the maintainers via GitHub or the security contact in
SECURITY.md.
