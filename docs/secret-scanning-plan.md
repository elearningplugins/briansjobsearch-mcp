# Secret-scanning rollout plan

## Goal

Prevent new credentials from reaching `main`, continuously check reachable Git
history, and finish the public-release audit with a scan of the exact commit
that will become public.

Use two independent controls:

1. A required Gitleaks CI check for pull requests and pushes.
2. GitHub native secret scanning and push protection when the repository is public.

Neither replaces incident response. A real exposed credential must be rotated
or revoked even if its commit is later removed.

## Status

As of 2026-09-24:

- Phase 1 is complete. The baseline is recorded in
  [the public-release audit](public-release-audit.md#secret-scan-baseline).
- Phase 2 is complete: `scripts/gitleaks.sh`, `scripts/gitleaks-compressed.toml`,
  `.gitleaksignore`, `.github/workflows/secret-scan.yml`,
  `npm run check:secrets`, and the self-test `npm run test:secrets`.
- Phase 3: the self-test covers every fake-credential case and runs in the
  same job on every pull request, push, and scheduled scan. That makes the
  disposable fake-credential pull request unnecessary; its commit would stay
  in `refs/pull/*` for good. Still to do: a manual full-history run on
  `main`, then make `gitleaks` a required check.
- Phase 4 and the final publication gate have not started.

## Coverage beyond patches

Plain `gitleaks git` reads only what `git log -p` prints, which misses two
places a value can hide. The scan covers both:

- **Merge resolutions.** `git log -p` prints no diff for a merge commit. The
  scan adds `--remerge-diff` (Git 2.36+), which prints what a merge changed
  beyond the automatic merge, such as a conflict resolution. Each finding
  keeps a commit fingerprint. For a conflicted file, Gitleaks reports the path
  with a `b/` prefix, so copy fingerprints exactly as printed.
  `--remerge-diff` prints nothing for a merge with three or more parents, so
  the scan refuses any octopus merge.
- **Compressed files.** `git log -p` treats a `.gz` file as binary. The scan
  decompresses every version that the selected commits add, puts each JSON
  row on its own line, and scans the result. For that scan it uses
  `scripts/gitleaks-compressed.toml`, which is the built-in rules plus
  reviewed false positives, each an exact anchored value for one rule.
  Fingerprints cannot work here, because a row's line number moves whenever
  rows are added.

A scan of the checked-out tree was considered and rejected. It would re-flag
every reviewed ATS identifier under line-number fingerprints that change
whenever those files are edited. It would also miss values that exist only
in history.

`scripts/gitleaks-selftest.sh` builds a throwaway repository with a generated
fake token. It fails if the scan misses that token in any of these places:

- an ordinary commit
- a conflict resolution
- an octopus merge
- an earlier `.gz` version
- a branch that is not checked out

It also fails if the compressed-file exceptions allow anything other than
their exact values, or if the token appears in the log.

## Known gaps

- **Pull-request refs.** CI fetches branches and tags. The `refs/pull/*/head`
  refs, including those of deleted branches, become fetchable once the
  repository is public, and only GitHub support can remove them. The
  publication gate therefore scans them once.
- **Squash and rebase merges.** A fingerprint names a commit. If a pull request
  adds a fingerprint for one of its own commits, merge it with a merge commit.
  Squashing or rebasing gives that commit a new SHA, and the push scan on
  `main` then fails.
- **Other archive formats.** Only `.gz` is decompressed, because the catalog
  is the repository's only compressed file. Committing another archive format
  needs its own decompression step.
- **Full-scan time.** Each catalog version adds about 2.5 seconds to a
  full-history scan, which is under a minute today. The job's 10-minute
  timeout allows for about 200 weekly catalog versions.

## Implementation decision

Run the checksum-pinned Gitleaks CLI from a repository script instead of using
`gitleaks/gitleaks-action`.

The repository belongs to a GitHub organization, and the hosted Gitleaks Action
requires a `GITLEAKS_LICENSE` secret for organization-owned repositories. A
pinned CLI script avoids adding a bootstrap secret, gives local and CI runs the
same command, and follows the existing `scripts/actionlint.sh` pattern.

Pin all of the following together:

- Gitleaks version.
- Release download URL.
- SHA-256 checksum for each supported runner archive.
- Expected binary name and archive layout.

Never use `latest`, a floating action tag, or an unverified downloaded binary.

## Files to add

- `scripts/gitleaks.sh`: download, checksum, cache, and run the pinned binary.
- `scripts/gitleaks-compressed.toml`: exact-value exceptions for reviewed false positives in decompressed `.gz` files.
- `scripts/gitleaks-selftest.sh`: fake-token regression cases that run in the same job.
- `.gitleaksignore`: exact fingerprints for reviewed historical false positives.
- `.github/workflows/secret-scan.yml`: required range scans plus scheduled and manual full-history scans.
- An optional `check:secrets` package script for the documented local command.

Do not add raw JSON or SARIF findings to the repository. Reports can contain the
secret itself. Keep the pre-publication report outside the repository and record
only the scanner version, commit, date, finding count, and review conclusion in
`docs/public-release-audit.md`.

## Phase 1: establish the reviewed baseline

1. Fetch every branch and tag needed for the audit.
2. Run the pinned Gitleaks version against all reachable history with
   `gitleaks git --log-opts="--all"`.
3. Compare the results with the 2026-09-14 audit, which found 22 generic-key
   candidates and classified them as public ATS identifiers.
4. Investigate every added, removed, or changed finding. Do not assume it is
   equivalent merely because it uses the same Gitleaks rule.
5. Add only individually reviewed finding fingerprints to `.gitleaksignore`.
6. Run the full-history scan again and require zero unreviewed findings.
7. Record the baseline review in `docs/public-release-audit.md` without copying
   detected values into the document.

Fingerprint exclusions are intentionally narrow. Do not allow-list the whole
catalog, fixtures, JSON files, a Gitleaks rule, or a broad token pattern: those
locations could contain a real future credential.

## Phase 2: add the CI workflow

Create a `secret-scan` workflow with least privilege:

- `permissions: contents: read`
- No access to repository or environment secrets.
- `actions/checkout` with `fetch-depth: 0` so the selected commit range exists.
- The checksum-pinned `scripts/gitleaks.sh` installer/runner.
- A short timeout and no `continue-on-error`.

Run it on:

- `pull_request`: scan the pull request base-to-head commit range.
- Pushes to `main`: scan the pushed range.
- `workflow_dispatch`: allow a maintainer to request a full-history scan.
- A weekly schedule: scan all reachable history.

Handle unusual event ranges explicitly:

- A force push or all-zero `before` SHA must fall back to a safe full-history scan.
- A manual or scheduled run always uses `--all`.
- A pull request from a fork must work without repository secrets.
- A shallow clone must fail clearly rather than silently scanning only `HEAD`.

The job should fail on any unignored finding. Its log should identify the rule,
commit, and path needed for investigation without deliberately echoing or
uploading the detected secret as a public artifact.

## Phase 3: verify the workflow

Before making the check required:

1. Confirm a clean branch passes both the range scan and manual full-history scan.
2. Run `npm run test:secrets`, which the `gitleaks` job also runs every time.
   It plants a generated fake token in a throwaway repository and confirms
   the scan fails for each hiding place, including an ordinary commit, a
   merge-conflict resolution and an earlier `.gz` version, without printing
   the token. Nothing is pushed, so no fake credential lands in `refs/pull/*`,
   where it would stay after the repository is public.
3. Confirm an existing reviewed ATS identifier remains ignored only at its
   recorded fingerprint.
4. Change the same file with a new secret-shaped value and confirm it fails.
5. Confirm the scheduled/manual job scans all history rather than only the
   default branch tip.
6. Run `npm run lint:workflows` and the normal repository checks.

Add the `gitleaks` job name to the `main` branch protection rules only after the
workflow has passed on `main`. Require the branch to be up to date before merge,
consistent with the existing lint and Node test checks.

## Phase 4: enable GitHub native protection

After changing the repository to public:

1. Open repository **Settings → Security and analysis** (or **Advanced Security**, if that is the label GitHub shows).
2. Confirm secret scanning is enabled. GitHub documents secret scanning as automatic and free for public repositories.
3. Enable repository push protection when available.
4. Enable validity checks and generic/AI detection if the repository plan exposes those options.
5. Confirm maintainers can access secret-scanning alerts under **Security**.
6. Review notification routing so a new alert reaches an active maintainer.
7. Verify the secret-scanning alerts API returns successfully rather than the current "disabled" response.
8. Review every initial GitHub alert against the Gitleaks audit; resolve false positives with a reason, not by deleting evidence.

GitHub native scanning recognizes provider-supported patterns and can block many
secrets before they enter history. Gitleaks remains required because GitHub
documents pattern and large-push limits, and the independent scanner can carry
repository-specific reviewed findings.

## Finding response

For every new finding:

1. Treat it as real until verified otherwise.
2. Do not paste the value into an issue, pull-request comment, chat, or CI artifact.
3. If real, rotate or revoke it first.
4. Remove it from the branch and assess whether it reached `main`, a release,
   an npm package, a fork, a cache, or a public log.
5. Decide whether history rewriting is warranted; deletion from `HEAD` does not
   remove a credential from Git history.
6. Document the remediation without reproducing the credential.
7. If false positive, record why after review. In history, add only its exact
   fingerprint to `.gitleaksignore`. In a decompressed `.gz` file, add only
   its exact, anchored value for that one rule to
   `scripts/gitleaks-compressed.toml`.

## Final publication gate

Immediately before changing repository visibility:

- [ ] The candidate commit is the tested tip of `main`.
- [ ] The required pull-request/range scan is green.
- [ ] A manual full-history Gitleaks scan of all reachable refs reports zero unreviewed findings.
- [ ] The same scan, in a fresh clone after `git fetch origin '+refs/pull/*/head:refs/remotes/origin/pull/*'`, reports zero unreviewed findings.
- [ ] The pinned version and checksums match the reviewed release.
- [ ] `.gitleaksignore` contains only individually reviewed fingerprints.
- [ ] `scripts/gitleaks-compressed.toml` contains only individually reviewed exact values, each anchored and limited to one rule.
- [ ] The scan result is recorded in `docs/public-release-audit.md` without secret values.
- [ ] `npm run check`, `npm test`, and `npm audit --omit=dev` pass.
- [ ] After visibility changes, GitHub native scanning and push protection are verified.

## Acceptance criteria

- Every pull request and push to `main` receives a required `gitleaks` result.
- Scheduled and manual runs scan all reachable history.
- Fork pull requests need no secret and cannot gain access to one.
- The known ATS identifiers do not fail CI, but a new finding in the same files does.
- Scanner downloads are version-pinned and checksum-verified.
- No raw secret report is committed or uploaded as a broadly visible artifact.
- The exact public-release commit has a recorded clean full-history scan.
- GitHub native secret scanning and push protection are active after publication.

## References

- [GitHub secret-scanning detection scope](https://docs.github.com/en/code-security/reference/secret-security/secret-scanning-scope)
- [GitHub push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection)
- [Gitleaks CLI](https://github.com/gitleaks/gitleaks)
- [Gitleaks Action organization-license requirement](https://github.com/gitleaks/gitleaks-action#questions)
