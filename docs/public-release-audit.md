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
environment gate are both configured. Before publication, rerun the secret
scan and clean-clone checks against the exact commit, review GitHub repository
metadata and access, and confirm that retaining the documented validation data
is still the desired decision.
