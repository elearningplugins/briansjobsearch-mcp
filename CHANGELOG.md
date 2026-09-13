# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Role-aware catalog sweep ordering (`src/core/sweepOrder.ts`): the slice is
  reordered by boards the family memory has matched, then by the industries a
  role family concentrates in (`src/core/roleIndustries.ts`). Always a
  permutation of the same slice — no source or board is dropped, and an
  exhaustive sweep returns the same postings it did before. Measured live:
  early yield improved in 8 of 8 paired trials across four role families.
  Ordering uses every role family the caller asked about, and a matched board is
  remembered for the family of the *posting* rather than of the query.
- `npm run bench:sources` — a stratified survey of how often each platform's
  boards actually carry a role, conditioned on industry. Manual, one pass,
  roughly `per × sources` requests; never scheduled and never in CI.
- `AI Engineer`, `AI/ML`, `generative AI` and `LLM` titles now reach the data
  family. "AI Engineer" is among the most-searched titles and previously matched
  nothing, so it got no role widening and no ordering at all.
- `sweep_results` returns `warnings`, and sweeps raise them as they happen
  rather than only in the final result. A crawl that runs for an hour behind a
  poll can now say what went wrong while it is still going wrong.
- `catalog.catalogSliceRows`.

### Added

- Adaptive per-host request limiting (`BJS_HOST_MAX_CONCURRENT`,
  `BJS_HOST_MIN_CONCURRENT`). The existing cooloff only reacted after a host had
  already refused us; nothing prevented the burst that earns the first 429. A
  single-platform sweep was measured at 32 concurrent reads and 400 requests a
  second against one ATS. Each host now starts at a ceiling, halves on a 429,
  and earns slots back on sustained success, and requests to a host under
  strikes are spaced rather than released together when its cooloff expires.
- `BJS_HOST_MAX_WAIT_MS` (default 10s): a request stops waiting out a host's
  cooloff past this and is reported as throttled instead. Consecutive refusals
  double the wait toward a minute and a sweep holds several slots per host, so
  one platform having a bad day could take workers out of a run with 126,000
  other boards to read. Strikes also decay: a refusal well after the previous
  cooloff expired restarts the backoff rather than continuing an old burst,
  which previously could only be cleared by a success the host was too deep in
  cooloff to be asked for.
- `sweep_results` reports `meta.throttled` — boards refused with HTTP 429, per
  platform, summed over the run — plus one warning saying so. Refusals were
  previously visible only as page-level warnings that were capped at fifty and
  never added up, so a sweep that tripped a limit reported a fraction of a
  platform as though that were its contents.

### Removed

- Source ranking from the sweep ordering, before it ever shipped in a release.
  Ordering platforms by matches-per-board-catalogued sorted the slice into
  contiguous blocks, so the first thousand boards became a single ATS: two live
  Data Engineer trials found zero jobs where the same sweep without it found
  thirteen, and a simulation on the real catalog puts the chance of a zero-yield
  opening at 100% whenever that one platform is quiet. A stratified survey also
  showed the estimate was biased — family-memory density is density of boards
  *read* — and ranked Lever last of the three platforms a random sample puts
  first. Source does carry real signal beyond industry (22.7% of Lever's
  software boards versus 2.0% of Join's), so this is worth redoing from measured
  rates and interleaved rather than blocked; `bench:sources` is the calibration.

### Fixed

- Job remote flags agree with known workplace classifications: hybrid and
  onsite postings are non-remote, while explicitly remote postings are remote.
  Optional office attendance and onboarding do not override remote wording;
  structured employer assertions and Ashby/Lever classifications are preserved.
  Workday detail enrichment rechecks the requested remote filter, with at most
  five detail attempts per requested result and 50 attempts per filtered call.
  Unchecked Workday candidates are skipped with a warning when this budget ends.

- `vendor_search` honors `limit: 0` as no result-count limit, returning all
  unique matches and continuing through later roles. Vendor query request and
  page caps still apply; elapsed-time budgets, including salary enrichment,
  apply when `budget_ms` is supplied. Positive limits and the default of 50
  are unchanged.

- SmartRecruiters report previews use the job-description section's prose,
  without section headings or preceding company boilerplate. Missing job
  descriptions fall back to section bodies; salary extraction still reads
  the full posting, including Additional Information.

- Corrected 23 Zoho catalog display names from each board's own published
  identity, so searches such as “Amazon” no longer return another company's
  board under the searched-for name. Added `catalog:rename` for guarded,
  name-only corrections to existing catalog rows. (#96)
- An exhaustive catalog sweep exhausted the heap and aborted at 24,400 of
  93,308 boards. The board cache was bounded at 40,000 entries — a bound it
  could never reach, because a cached posting retained far more than it held: a
  300-character snippet is a V8 `SlicedString` pointing into the board's whole
  HTTP response, so keeping the snippet kept the markup it was cut from.
  Measured over 188 real boards, 38.0MB retained held 1.0MB of postings.
  Postings are now flattened on the way into the cache and the cache is bounded
  by bytes (`BJS_BOARD_CACHE_MAX_BYTES`, default 256MB) as well as by count.
  Measured over 150 boards: 237.9KB per board to 7.1KB, a full sweep from
  22.73GB to 0.67GB, with the second-search hit rate and the jobs found
  unchanged.
- Paylocity postings reported neither pay nor an employer. The board JSON
  truncates every description to about 110 characters and its token is a UUID,
  so `attachSalaries` — which covered ADP, Ashby, Lever, UltiPro,
  SmartRecruiters and Greenhouse — had nothing to read and no branch to read it
  with. Both now come from the posting page, where Paylocity states pay at the
  bottom under "Salary Description".
- `render_report` rendered happily while a catalog sweep was still running,
  producing a page indistinguishable from a complete one — same layout, same
  confident list, nothing saying most of the catalog went unread, and rows that
  had not been through the sweep's salary pass. It is now refused, and
  `sweep_results` no longer invites it. `allow_partial: true` still renders,
  stamping the coverage on the page, for when a report is wanted early.

- Connection pools are recycled during a long sweep. Node's `fetch` keeps an
  undici pool per origin and never evicts an idle one, and about a third of the
  catalogue is on per-employer hostnames — every Workday tenant, BambooHR, Zoho,
  Personio and Breezy customer is its own origin. A full sweep therefore grew
  the heap by roughly 15KB a board and never plateaued, which is why it wanted
  gigabytes: two heap snapshots, at 5,150 and 20,000 boards, held 64,644 undici
  objects growing 3.7-3.8x in lockstep with the board count. Recycling reclaims
  about 20MB per 250 boards on those platforms.
  - `BJS_POOL_RECYCLE_ORIGINS` (default 1000): distinct hosts held before the
    pools are recycled.
  - `BJS_POOL_RECYCLE=off`: disables it outright. It is also skipped
    automatically when a dispatcher was already installed when this server made
    its first request, so an application's proxy, TLS or connection settings are
    never replaced.
- A sweep for several roles was ordered by the first one alone. Measured on the
  shipped catalog, a Software Engineer + Registered Nurse sweep read zero
  healthcare boards in its first five thousand — worse for the nurse half than
  catalog order, which reaches 107 in the first thousand. Only the family
  memory used to depend on this, and that is usually empty, so it cost nothing
  visible until the industry hint arrived.
- `test/sweepRunner.test.ts` swept all 7,179 Greenhouse boards exhaustively over
  the network at concurrency 1 to assert that two values are numbers. Measured
  at over ten minutes on a slow network; now bounded by a start offset.

- A failing cross-company index leg is now a warning instead of a `log.debug`
  line. `vendorSearch` does not throw when a platform refuses it — it returns
  the failure as a warning and an empty list, and `createSweepRunner` was
  discarding those, so losing the one leg that makes a sweep feel fast was
  invisible to anyone watching a status bar.
- A sweep for a role that matches no known family now says so. It previously
  fell back to raw catalog order in silence, which is the difference between a
  first result in seconds and one an hour later.
- `bench:order` no longer writes to the family memory while measuring it.
  Strategies ran back to back against the same draw, so the first strategy
  recorded the boards it matched and later ones read them back as things they
  already knew — inflating exactly the comparison the benchmark exists to make.
  The memory is now read once per family and held for the whole run.
- `npm test` runs with `BJS_FAMILY_MEMORY=off`, so tests no longer read the
  developer's own accumulated memory.
- A host's cooloff was last-response-wins: with many requests in flight, a 200
  that *started* before a 429 could finish after it and clear the refusal the
  429 had just established, releasing the queue into a host asking us to stop.
  A success now only clears a cooloff established before that request began.
- A cancelled sweep left its pacing behind. Spacing reservations were tracked as
  a single "next slot" cursor, so an aborted request could only give back the
  most recent one; the rest kept delaying whatever asked that host next, in a
  long-lived server across unrelated sweeps. Reservations are now held as a
  cancellable list, and only a request that actually started paces the next one.
- Non-numeric values for the host limit and cooloff variables silently disabled
  those limits rather than falling back to the default: `Number("nonsense")` is
  `NaN` and every comparison against `NaN` is false, so the guard never fired.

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
