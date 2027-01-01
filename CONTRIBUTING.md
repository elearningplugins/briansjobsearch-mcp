# Contributing

Thanks for helping improve Brian's Job Search MCP. This project ships as a
local stdio server. The former hosted HTTP proposal is retained only as
[historical design](docs/tier2-hosted-server.md); no hosted service is planned.

## Setup

Requires Node.js 20.18.1+.

```bash
git clone https://github.com/elearningplugins/briansjobsearch-mcp
cd briansjobsearch-mcp
npm ci
npm test
```

## Making changes

1. Open an issue or comment on an existing one before large features.
2. Branch from `main` (or the active release branch named in the open PR).
3. Keep diffs focused — match surrounding style and naming, except for comments.
4. Write every comment on a single line: one `//` line, a one-line `/** ... */`, or one `#` line in YAML. A comment
   never spans lines, even where the surrounding code's comments do, and a multi-line comment you edit becomes one line.
5. Add or update tests when behavior changes.
6. Run `npm run check` and `npm test` before opening a PR.

## Static checks

```bash
npm run lint        # read-only; the same command CI runs
npm run lint:fix    # apply ESLint's safe fixes
npm run format      # Prettier over everything it does not ignore
npm run format:check  # read-only; the same command CI runs
npm run lint:workflows  # actionlint (+ ShellCheck if installed) over .github/workflows
npm run docs:check  # the README platform table, versions, environment defaults and doc links match the code
npm run check:public-copy  # stale public wording, including hidden .changeset files
npm run check:unused  # Knip: dependency hygiene and config warnings fail, unused exports are listed for review
npm run check:package  # the npm tarball holds the runtime, catalog and notices, and no tests or scripts
npm run check       # every read-only check; the full test suite is `npm test`
npm run check:secrets  # Gitleaks over every local ref; add `-- origin/main HEAD` for just your branch
npm run check:audit    # npm audit over production dependencies; CI fails on any advisory, and also audits a fresh install of the packed package
npm run check:registry # server.json against the MCP Registry schema, with the pinned mcp-publisher
npm run check:mcp      # the built server through the official MCP Inspector CLI
BJS_UPDATE_TOOL_CONTRACT=1 npm test  # rewrite test/fixtures/tool-contract.json after an intended tool change
npm run test:secrets   # the scanner still catches fake tokens in commits, merge resolutions and .gz files
```

`eslint.config.mjs` holds the configuration. It is type-aware, so it takes
roughly 30 seconds over the whole tree; pass file paths to lint a few files.

**Errors fail CI.** They cover the things `tsc` does not: promises that are
never awaited or handled, promises used as conditions, unused imports and
variables, unexplained `@ts-` suppressions, runtime import cycles, imports of
tests or entry points from shared runtime code, Node built-ins without the
`node:` prefix, and — because stdout _is_ the MCP transport — any
`console.log`/`console.info`/`process.stdout.write` outside `src/cli/`. Log
through `src/log.ts`, which writes to stderr. The check matches direct calls
only; an alias like `const out = console` slips past it, and the pruned MCP
smoke test in CI remains the runtime proof that stdout stays clean.

**Warnings fail CI too** (`--max-warnings 0`). External JSON — an ATS
payload, a search-engine response, a file someone wrote — is `unknown` at the
boundary and is read through `src/core/json.ts`: `rec()`, `list()` and
`records()` narrow to an object, an array, or an array's object entries, and
`text()` spells out a string, number or boolean and turns anything else into
`""`. A cast is not a migration; narrow at the boundary and let the types flow.
In tests, parse a tool's reply with the output schema it declares in
`src/mcp/outputSchemas.ts` rather than casting it.

Conventions:

- An intentionally unused parameter or binding starts with `_`.
- `// eslint-disable-next-line <rule> -- <why>` on the one line that needs it,
  never a file-wide disable. An unused directive is itself an error.
- In tests, `test(...)`, `describe(...)` and the hooks are known-safe calls; any
  other promise you forget to await is still reported.

`npm run lint:workflows` uses an `actionlint` on your PATH if there is one,
and otherwise downloads the release pinned in `scripts/actionlint.sh`, checks
its SHA-256, and caches it under `~/.cache/briansjobsearch-mcp`. Install
ShellCheck (`brew install shellcheck`) so the inline `run:` steps are checked
too; CI's runner has it. Bump the version and every checksum together.

`npm run check:secrets` runs `scripts/gitleaks.sh`, which pins Gitleaks the
same way. It always uses the pinned binary, even when `gitleaks` is on your
PATH, because each release changes the rules and therefore the findings. It
reads each commit's patch and, through `--remerge-diff`, what each merge
changed beyond the automatic merge, such as a conflict resolution. Git 2.36 or
later is required, and an octopus merge is refused because Git cannot show
what one changed. Every committed version of a `.gz` file is also
decompressed, one JSON row per line, and scanned. With no arguments it covers
all history, which takes about a minute because every catalog version is
decompressed. It is not part of `npm run check` because it reads every local
branch, including ones that never leave your machine.
`npm run test:secrets` runs the scanner against a throwaway repository of
generated fake tokens and fails if any hiding place goes unread.

The `secret-scan` workflow's `gitleaks` job runs both. It scans the commits
each pull request or push to `main` adds, and all history weekly and on manual
dispatch. Findings are printed with the value redacted.

If `gitleaks` fails, treat the finding as real, and never paste the value into
an issue, comment, or chat. If it is a credential, rotate or revoke it first.
Deleting it from `HEAD` does not remove it from history. If review shows a
false positive in history, add its fingerprint to
`.gitleaksignore` exactly as printed, under a one-line comment giving the
reason. Merge that pull request with a merge commit: a fingerprint names a
commit, and squashing or rebasing gives the commit a new SHA. A decompressed
`.gz` file has no stable fingerprint, so a reviewed false positive there goes
in `scripts/gitleaks-compressed.toml` as an exact, anchored value for one
rule, never a pattern.

The catalog summary and platform table between their markers in `README.md`
are generated. Edit `src/core/platformFacts.ts` when platform behavior changes,
run `npm run docs:platforms`, and commit both; `docs:check` also reads the
shipped catalog and fails when either block disagrees or a marker is missing.

### Add a platform

Implement its reader in `src/core/expandBoards.ts`, add the corresponding
source and URL resolution in `src/core/sources.ts`, and describe only verified
fields in `src/core/platformFacts.ts`. Add fixture-based coverage for the list
and detail payloads, including malformed external JSON. Run `npm run
docs:platforms`, `npm run check`, and `npm test`. Avoid live network tests in
the committed suite.

### Contribute boards

`bjs catalog --file-issue elearningplugins/briansjobsearch-mcp` offers the
boards your runs reached that the shipped snapshot lacks. It prints the issue
and files it only when run again with `--yes`: the list names companies you
reached during a search, so read it before sharing it. Without the CLI, use
the **Suggest job boards** issue form.

The issue carries the same write-up as the weekly board refresh pull request
(`src/core/catalogReport.ts`) — counts per platform, the structural gate's
result, names that do not match their token, and the review questions — and a
workflow labels both `boards`. Maintainers save its `boards.json` block, or
the file `bjs catalog --export-learned` writes, under `data/contributions/` and
fold it in with `npm run catalog:promote -- <file>`.

The weekly `refresh catalog` workflow also reads Common Crawl's URL index
(`npm run catalog:export -- --common-crawl latest`). It reads the static
`cluster.idx` and byte ranges of the index shards for each ATS host, never
the overloaded query server, and adds only boards that answer one list
request.

With `latest`, a run picks its crawl in this order: an unfinished crawl,
oldest first; then the oldest crawl not yet credited in `source_dataset`,
among the newest 12 the index lists and no older than the oldest crawl
already credited, so a release published between two runs is not skipped.
`--common-crawl-since <crawl id>` sets an earlier starting point, and naming a
crawl (`--common-crawl CC-MAIN-2026-43`) reads exactly that one. Each board is
settled as live, not answering, or unreadable by its reader. A board that was
throttled, refused, or hit a failing server or network is retried in a later
run; after 3 runs without an answer it is set aside so it cannot hold the
crawl open. Once every board is settled, the crawl is credited and later runs
skip it. If the index cannot be read, the refresh carries on without it and
retries the next week.

It also works through open-jobs' final board list
(`--open-jobs`, with `--open-jobs-budget <minutes>`, default 10). The project
shut down in October 2026, leaving `slugs.json` (CC0); the export reads it at
its last commit, checks the boards the list lacks the same way as a crawl's,
and credits it once every board is settled. A platform that answers 429 is
left alone for the rest of that run, so its other boards wait for the next run
instead of each counting toward being set aside. Progress starts from
`data/open-jobs/open-jobs-2026-09-08.json`, which holds the boards a local
check found not answering (those it found live are already in the list), and
that file is removed once the list is finished.

The same run learns the full address of GoHire boards stored by code: never
asked codes first, then failed codes once their retry date passes (a week
after a temporary failure, four weeks after a 404, doubling to 8 and 24
weeks). It stops at the first 429 and at its time budget.

All of that progress (which GoHire codes were asked, how far each crawl has
got, and a crawl's board list) is kept outside the repository with
`--state-dir`. The workflow restores it from the last run's `refresh-state`
artifact and saves it again at the end, so two runs before a refresh pull
request merges never redo each other's requests. Artifacts last 90 days;
older progress simply starts over. Without `--state-dir`, crawl progress is
kept in `data/common-crawl/<crawl>.json` as before, and an existing file there
is still read until its crawl is finished. The pull request's write-up lists
each step's checks, retries, backlog, budget stops and failures. Promote a
backfill with `--credit "Common Crawl <crawl id> URL index"` for each crawl it
read.

A board's name is the one it states about itself. `npm run boards:audit -- --out <file> --review <file>`
reads every shipped Zoho board's own name. `--out` gets a rename for each
contributed row whose board names a different company; read it, then apply it
with `npm run catalog:rename -- <file>`. `--review` lists the rows where the
company dataset and the board disagree. Most are a legal name, a rebrand or a
parent company, and a row's name is only read when someone looks a company up
by name, so leave them unless one is plainly another company's board.

`knip.jsonc` names every entry point — both executables, the package's
public entry, the tests and their helpers, and the maintenance scripts. An
unlisted, unused or unresolved dependency and an unreferenced file fail the
check. Unused exports and types are warnings: many are the library surface
reached through `main`, and that surface has not been written down yet, so do
not delete an export to quiet Knip without checking who might import it.
`npm run check:unused` also fails on Knip's own configuration warnings, such as
an issue type in `rules` that this Knip version no longer knows, and on
configuration hints.

## Tests

```bash
npm test                    # full suite
npm run test:catalog        # catalog only
npm run test:mutation:file  # Stryker on files you changed
```

Mutation testing is local and slow; CI runs the unit suite only. Stryker
runs the tests you name in `STRYKER_TESTS` under the same environment and
network guard as `npm test`, so any built test file can be pointed at:

```bash
STRYKER_MUTATE=src/core/json.ts STRYKER_TESTS="dist/test/json.test.js" npx stryker run
```

`test/searchRecall.test.ts` checks that every representative search still
matches each posting in `test/fixtures/recall/baseline.json`, a snapshot of
4,000 public posting titles. When a change is meant to drop matches, rebuild
and rewrite the baseline, then review every loss it prints before committing:

```bash
npm run build && node scripts/update-recall-baseline.mjs
```

`scripts/snapshot-recall-titles.mjs` retakes the title snapshot from public
boards; it is a network script and never runs in CI.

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

## Releases

Releases are automated with [Changesets](https://github.com/changesets/changesets).
Contributors never bump versions, edit `CHANGELOG.md` directly, or publish.

### For every pull request

If the change is something a user would notice, add a changeset:

```bash
npx changeset
```

Choose `patch`, `minor` or `major`, then write the changelog entry in prose —
the same voice `CHANGELOG.md` has always used. Commit the generated
`.changeset/*.md` file with the PR. A docs, CI, or dependency PR that changes
nothing user-visible adds no changeset and does not trigger a release.

### What happens on merge to `main`

1. The `release` workflow runs the test suite.
2. If changesets are pending, it opens (or refreshes) a single pull request
   titled **Release the pending changesets** that bumps `package.json`,
   `package-lock.json` and both `server.json` version fields, deletes the
   consumed changesets, and writes the new `CHANGELOG.md` section. Ordinary
   merges only update this PR; they never release.
3. GitHub does not start `pull_request` workflows for a PR opened or updated by
   the repository's `GITHUB_TOKEN`. After the bot finishes its final update,
   close and immediately reopen the generated PR as a maintainer. The `reopened`
   event starts `lint`, `gitleaks` and the Node 20/24 tests against the release candidate.
   Review the generated versions and changelog, wait for every required check,
   and then merge.
4. Merging that PR runs the workflow again with nothing pending, so it creates
   the `vX.Y.Z` tag on the merge commit and a GitHub release whose notes are the
   changelog section.

### Public distribution (opt-in)

Creating a GitHub release does **not** publish anywhere. The `publish` job
runs only when both gates pass:

- the repository variable `BJS_PUBLISH_NPM` is set to `true`, and
- the `release` environment approves the run (configure required reviewers in
  Settings → Environments).

It then publishes to npm with provenance via OIDC trusted publishing (register
this workflow as a trusted publisher on npmjs.com first) and to the MCP
Registry with `mcp-publisher` after `mcp-publisher validate server.json`
passes. Leave the variable unset until attribution work (#54) and package
ownership are settled.

Each destination is skipped when it already carries the version, so a failure
partway through never strands a release: re-run the failed job, or run the
`release` workflow manually with the release tag (for example `v0.4.1`) as
its input. A manual run checks out that tag — never the tip of `main` — and
refuses to proceed unless the tag is on `main`, matches the `package.json`
version, and has a GitHub release.

### Before the first automated release

- Settings → Actions → General → enable **Allow GitHub Actions to create and
  approve pull requests**, or the release PR cannot be opened.
- The release PR is opened with `GITHUB_TOKEN`, which does not trigger the
  `test` workflow on that PR; the `release` workflow runs the suite on `main`
  before tagging instead. Use a fine-grained PAT as `github-token` if you want
  PR checks on it too.

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Report
conduct concerns to the maintainers through GitHub. For sensitive concerns,
request private follow-up without including sensitive details publicly.
