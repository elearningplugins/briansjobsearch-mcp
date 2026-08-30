# Releasing

This project ships as an **npm package** and (optionally) an **MCP Registry**
entry. Local stdio is the supported deployment today; hosted HTTP is Tier 2
(see [docs/tier2-hosted-server.md](docs/tier2-hosted-server.md)).

## Preconditions

1. Tier 1 security fixes for the target version are merged to `main`.
2. `npm test` passes locally.
3. `CHANGELOG.md` is updated with the version and date.
4. `package.json`, `server.json`, and `CHANGELOG` agree on the version number.
5. `npm audit --omit=dev` reviewed (no unmitigated critical issues).

## Version bump

```bash
npm version patch   # or minor / major
```

This updates `package.json` and creates a git tag. Then:

1. Edit `server.json` `"version"` and the npm package `version` field to match.
2. Commit if `server.json` changed after the tag step (or bump versions together
   before tagging).

## Publish to npm

```bash
npm ci
npm test
npm publish --access public
```

Do **not** publish until Tier 1 P0 for that version is on `main` (see issue #26).

While the GitHub repository is **private**, collaborators install from a clone
(see README). Do not publish [server.json](server.json) to the MCP Registry or
expect `npx briansjobsearch-mcp` to work until npm publish completes.

## MCP Registry (Tier 3)

After npm publish:

```bash
# Install mcp-publisher CLI per https://modelcontextprotocol.io/registry/quickstart
mcp-publisher validate server.json
mcp-publisher publish
```

Registry name must match `mcpName` in `package.json` and `"name"` in
`server.json` (`io.github.elearningplugins/briansjobsearch-mcp`).

## GitHub release

Create a release from the tag with notes copied from `CHANGELOG.md`.

## What not to automate yet

- Pushing to npm on every `main` commit (wait for explicit release tags).
- Registry publish before npm (registry metadata points at npm artifacts).
- Docker / hosted deploy (Tier 2).
