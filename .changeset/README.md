# Changesets

Every pull request that should appear in the next release adds one file here:

```bash
npx changeset
```

Pick `patch`, `minor` or `major` and write the changelog entry in prose, the
same way `CHANGELOG.md` has always been written. A PR that changes nothing a
user would notice (docs, CI, dependency bumps) adds no changeset and never
triggers a release on its own.

On every push to `main` the release workflow collects the pending changesets
into a single "Release vX.Y.Z" pull request that bumps `package.json`,
`package-lock.json` and `server.json`, and writes the `CHANGELOG.md` section.
Merging that PR tags the commit and creates the GitHub release; nothing is
published anywhere until then.
