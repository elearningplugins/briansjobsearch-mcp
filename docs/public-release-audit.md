# Public-release audit

Audit date: 2026-09-14. Scope: current `main` and all reachable Git history.
This records evidence for issue #24 and the remaining decisions before changing
the repository from private to public. It does not mean publication or public
package distribution has occurred.

## Repository content and history

- Gitleaks 8.30.1 scanned all 332 reachable commits (about 5.75 MB), with its
  downloaded archive verified against the release checksum. It reported 22
  generic-key candidates. Manual review found public ATS board/customer IDs in
  fixtures, contribution records, scripts, and validation output rather than
  credentials. Twenty-one are also present as board tokens in the shipped
  catalog; the remaining historical Paylocity ID is a public request parameter
  in a URL-resolution test. No credential, cookie, private key, or access token
  was found. Keep the redacted report as an audit artifact outside the repo.
- The only commit authors are Brian Batt at the intended public support address
  and Dependabot's GitHub noreply identity.
- Deleted history contains a local `node_modules` symlink whose target includes
  the developer's username and checkout path. It carries no credential or
  private content, and there is no machine-specific path in the current tree.
- Tracked `test-runs/2026-08-26` JSON contains public employer names, job titles,
  posting URLs, and excerpts gathered by generic QA, software engineering,
  data, marketing, and product-role benchmarks. It contains no resume or named
  job seeker's identity. Retaining it preserves reproducible evidence, but the
  project documents that learned contribution files can reveal search interests
  and must be reviewed before sharing.

No history rewrite is indicated by these findings. A fresh secret scan should
still be run immediately before publication because history may change.

## Secret-scan baseline

Baseline date: 2026-09-24. This is the reviewed starting point for the
`secret-scan` workflow. It is not the pre-publication scan, which must be
repeated against the exact candidate commit.

- Scanner: Gitleaks 8.30.1 with its built-in rules, run through
  `scripts/gitleaks.sh`. The release checksums file matches GitHub's asset
  digests, and each pinned archive was verified against it.
- Target: a fresh clone at `main` =
  `f8cdbe1d8e34c80680198a5fb9d0570e3c8f7442`. Every remote branch and tag
  (14 refs, 422 reachable commits) was included, and Gitleaks read the 343
  commits that carry a patch (about 5.85 MB). A `--mirror` clone adds the 71
  `refs/pull/*` refs that become fetchable when the repository is public. It
  reached 434 commits, 350 of them with patches, and produced the same findings.
- Before review: 22 `generic-api-key` findings, the same count and rule as the
  2026-09-14 audit. They cover 14 distinct values in 9 commits dated 2026-08-23
  to 2026-09-04. All of those commits predate that audit, and no later commit
  adds a finding. The earlier report was not retained, so the findings could
  not be compared fingerprint by fingerprint.
- Review: every value is a board token in the shipped catalog, both at
  audit-era `main` (`8704512`) and at the scanned commit. The values are
  Paylocity and ADP UUIDs and Workable, SmartRecruiters, Lever, and GoHire
  slugs. They appear in tests, the ADP live-check script, promoted contribution
  records, and validation output. None is a credential. The earlier audit
  counted the Paylocity UUID in `test/catalog.test.ts` separately, as a
  URL-resolution parameter. It is the path segment of a public
  `recruiting.paylocity.com` URL and also a catalog token. Either reading gives
  the same conclusion.
- `.gitleaksignore` lists exactly these 22 fingerprints, with one comment per
  group giving its reason. After adding it, the clone and the mirror both
  reported 0 findings.
- Merge resolutions: a rescan with `--remerge-diff` covered all 71 merges,
  including those reachable only from `refs/pull/*`. It produced the same 22
  findings and nothing more. Five merges carry conflict-resolution content,
  and none of it is flagged. No octopus merge exists.
- Compressed catalog: `git log -p` treats `data/catalog/boards-v1.json.gz` as
  binary, so the history scan never reads it. Each of its 17 committed versions
  was decompressed and scanned with one JSON row per line. Every version
  contains the same three findings, which are two distinct values, both false
  positives:
  - The industry label `primary/secondary`, which `generic-api-key` reads as a
    value because the name before it contains "api" (for example "Chapin
    School").
  - The French company-name word `ETABLISSEMENTS`, which `linkedin-client-id`
    reads after a board token that contains "linkedin".

  A fingerprint cannot hold these values, because a row's line number moves
  whenever rows are added. `scripts/gitleaks-compressed.toml` therefore allows
  each value exactly, for its one rule, in decompressed `.gz` scans only. These
  two public catalog strings are the only detected values reproduced anywhere.
  With that file, every version scans clean.
- The unredacted reports were used for this review only and were not retained.
  Neither this document nor `.gitleaksignore` reproduces a detected
  credential-shaped value.

## Pre-publication gate

Gate date: 2026-09-24. Candidate commit: `main` =
`10319296e2638d423e2f6ccc8ad119ce4c572791`. The repository is still private.
This records every gate item that can be checked before visibility changes.
Merging this record moves `main`, and that commit is covered by its own
required `gitleaks` check. If anything else lands before publication, rerun
these checks against the new tip.

- Required checks: `gitleaks` is required on `main`, alongside `lint` and the
  Node 20 and 24 tests, and branches must be up to date. The push scan of the
  candidate passed.
- Full history on GitHub: the manual `secret-scan` run 36077013585 on the
  candidate passed with 0 findings. It scanned 352 commits, including merge
  resolutions, and all 17 catalog versions decompressed. All 9 self-test
  cases passed.
- Fresh clone including `refs/pull/*/head` (81 refs, 434 commits, 72 merges,
  no octopus merge): `npm run check:secrets` scanned 359 commits and 17
  catalog versions with 0 unreviewed findings, and `npm run test:secrets`
  passed.
- Pin: Gitleaks 8.30.1 is still the latest release, and each pinned checksum
  matches GitHub's asset digest.
- Exceptions: `.gitleaksignore` holds the 22 reviewed fingerprints, and
  `scripts/gitleaks-compressed.toml` holds the 2 reviewed exact values.
  Neither file has changed since its review.
- Clean clone on Node 24.11.0: `npm ci`, `npm run check` and `npm test` all
  passed; the tests ran 1,301 with 0 failures. `npm audit --omit=dev` found
  0 vulnerabilities across 95 production dependencies.
- Other text that becomes public was scanned with the same rules: 55 issues,
  67 pull requests, their comments and reviews, 3 releases, and commit
  comments. There were 4 findings, all in the bodies of issues #84 and #87,
  the board suggestions later promoted as
  `data/contributions/2026-09-04-issue-87.json`. They are the same public
  board tokens already reviewed in that file: an ADP UUID and a Workable
  slug. Nothing else was found.
- Actions: there are no repository, environment, or Dependabot secrets and no
  variables, so no registered secret can appear in a public workflow log.
  There are no artifacts, and the releases carry no assets. The repository
  has no wiki content and no Pages site.
- Access: the owner is the only collaborator. There are no teams, deploy
  keys, webhooks, or pending invitations. The default workflow token is
  read-only. The owner is a personal account, not an organization.

Remaining after visibility changes:

- Confirm secret scanning is on and enable push protection. Enable validity
  checks and generic detection if they are offered. Check that alerts reach
  the owner and that the secret-scanning alerts API responds. Resolve each
  initial alert against this audit with a reason, including any alert for
  the board tokens in issues #84 and #87.
- Require approval for fork pull request workflows from all outside
  contributors. GitHub does not offer this setting on private repositories.

## License, attribution, and provenance

- Code remains MIT under `LICENSE`.
- `NOTICE` names Brian Batt, Brian's Job Search, the canonical repository, and
  the methodology and trademark documents. It is included in the npm package.
- `data/catalog/LICENSE` applies CC-BY-4.0 only to Brian Batt's rights, where
  applicable, in the compiled catalog's selection, arrangement, and original
  annotations. It expressly preserves upstream MIT grants and does not claim
  ownership of independently obtained public board identities or URLs.
- `THIRD_PARTY_NOTICES.md` retains upstream notices and explains how they
  coexist with the catalog license. `package.json` identifies the author and
  repository and uses `MIT AND CC-BY-4.0` because both components ship.
- HTML reports visibly credit the Brian's Job Search methodology. The README
  identifies this repository and the intended MCP Registry name as canonical.
- The hosted-service proposal is marked cancelled and retained as historical
  design; it makes no product commitment.

## Runtime conduct and documentation

- README documents that ATS reads are public and keyless, authentication and
  CAPTCHAs are not bypassed, and browser search is opt-in outside MCP stdio.
- README documents adaptive per-host concurrency and cooloff defaults. The
  source has a 16-request initial per-host ceiling, a floor of 2, a 1.5-second
  initial cooloff, a 60-second cooloff ceiling, and a 10-second wait cap.
- The three excluded boards carry dated, measurable reasons about duplicated or
  undifferentiated postings. The comments frame these as validation observations
  and do not generalize beyond the observed board behavior.
- The README distinguishes the shipped catalog, persistent local board and
  family memory, in-memory sweep/posting/request state, and generated reports.
  Catalog row/platform/size facts are generated from the shipped snapshot.
- `CONTRIBUTING.md` describes clean setup, static checks, tests, adding a
  platform, reviewing and contributing learned boards, security reports, PRs,
  and Changesets releases. `SECURITY.md`, issue templates, a PR template, and
  CODEOWNERS are present.

## Verification recorded for this audit

- Clean private clone: `npm ci` and TypeScript build passed.
- `npm test`: 1,282 passed, 0 failed before the audit changes.
- `npm audit --omit=dev`: 0 vulnerabilities across 92 production dependencies.
- The `0.4.0` npm tarball installed with production dependencies in an empty
  directory; both compiled executables were present for smoke testing.
- GitHub's current `main` test and static-check workflows passed. `lint`, Node
  20 tests, and Node 24 tests are required status checks with strict updates.
- Mutation testing remains a documented local, changed-file check because a
  full Stryker run rebuilds per mutant and is unsuitable for merge latency.

## Publication boundary

Changing repository visibility, publishing to npm, and publishing to the MCP
Registry are separate external actions. The release workflow keeps public
distribution disabled unless `BJS_PUBLISH_NPM=true` and the `release`
environment gate are both configured. Before publication:

- Rerun the secret scan against the exact commit, in a fresh clone that has
  also fetched `refs/pull/*/head`. Those refs become public with the
  repository.
- Confirm that `.gitleaksignore` and `scripts/gitleaks-compressed.toml` hold
  only reviewed entries.
- Rerun the clean-clone checks against the exact commit.
- Review GitHub repository metadata and access.
- Confirm that retaining the documented validation data is still the desired
  decision.
