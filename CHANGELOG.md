# Changelog

## 0.4.4

### Patch Changes

- [#127](https://github.com/elearningplugins/briansjobsearch-mcp/pull/127) [`5add950`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/5add950bb15faea952e149f5240aeffdea406415) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Public install and security guidance now matches the local-only project and its current release. Full-sweep guidance distinguishes web searches performed by the assistant's service from the separate MCP-server sweep and explains that ATS throttling may briefly affect other visits from that network.

## 0.4.3

### Patch Changes

- [#124](https://github.com/elearningplugins/briansjobsearch-mcp/pull/124) [`ced83f3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/ced83f32e2ad6e5da247c48d71b6f24e4514c03e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `expand_boards` no longer hands back another company's board for a name in `companies`. A board that answers to a guessed token now has to state a matching name before it is used: Greenhouse's `company_name`, Workable's account name, the Zoho portal's own name, the Lever page title, Ashby's organization or BambooHR's company record. One that names someone else, such as `zoho:amazon`, which is AudioTronix's, is left out and named in `warnings` with the name it states, so it can still be passed in `boards` on purpose. A first-word guess on a board that states no name is not used at all, and a Zoho board listed in the `.eu`, `.in` or `.com.au` data centre is now probed there rather than at a `.com` address that does not exist. Boards are now remembered under the name they state rather than the name that was searched for, and a name a board states replaces one an earlier run guessed. `npm run boards:audit` reads every shipped Zoho board's own name and lists the rows named for a different company.

- [#125](https://github.com/elearningplugins/briansjobsearch-mcp/pull/125) [`bfb3eac`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/bfb3eacc1595cdcffb3ce9718432fa29de77de51) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The shipped catalog grows from 126,832 boards to 180,275. The 53,443 new boards were found in Common Crawl's URL index for 2025 and 2026, plus a small number from job-title searches, and each one answered a request to its own ATS before it was added: Join 15,548, Paylocity 7,686, ADP 4,113, BambooHR 3,047, Teamtailor 2,416, Recruitee 2,156, JazzHR 2,080, Workday 2,020, Breezy 1,756, Dayforce 1,731, Workable 1,572 and more across 26 platforms. The weekly catalog refresh now reads each new Common Crawl crawl as it is published (`npm run catalog:export -- --common-crawl latest`) and adds the boards in it that answer. `catalog:promote` takes `--credit` to record the sources a contribution came from. Workday URLs no longer read a lowercase or bare locale (`/en-us/careers`, `/es/AES_MCAC`), Workday's own `/wday/cxs/` API path, or a crawled `robots.txt` as the board's site.

- [#124](https://github.com/elearningplugins/briansjobsearch-mcp/pull/124) [`9e78f4e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/9e78f4e1378772ade871033706730c79968913ec) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Requests to an address a caller or a board supplied — `verify_jobs`, `scan_site` and `expand_career_page` URLs, page enrichment, and boards whose token names a host — now check every address a name resolves to when the connection is made, not only beforehand, and refuse private networks and non-web ports. IPv4-mapped IPv6 addresses are recognised in every written form. `httpTextPrefix` never returns more than its byte cap, even for malformed UTF-8. Node.js 20.18.1 or newer is now required.

## 0.4.2

### Patch Changes

- [#119](https://github.com/elearningplugins/briansjobsearch-mcp/pull/119) [`a7dee78`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/a7dee789ee5a00d83a8b4597fabe9a688556bdf5) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `bjs catalog --report` and `--file-issue` now write the same review template the weekly board refresh opens its pull request with: counts per platform, the structural gate's result, new and renamed boards whose name shares nothing with their token, and review questions answered from the data. A board learned twice is offered once, under the name the learned store keeps for it. Ashby's API URLs (`api.ashbyhq.com/posting-api/job-board/<org>`) now resolve to the board they name instead of a nonexistent `posting-api` board. The board export (`npm run catalog:export`) keeps the attribution entries promotions and renames add, names jobseek boards by company name rather than slug, and corrects rows that shipped under a slug.

## 0.4.1

### Patch Changes

- [#113](https://github.com/elearningplugins/briansjobsearch-mcp/pull/113) [`d42677f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/d42677f4acc69d1b2a98a23bf0f30f342f486b46) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Ship project attribution and catalog license notices, identify Brian Batt as the package author, and credit the methodology explicitly in HTML reports. Code remains MIT; the project's rights in the compiled catalog are CC-BY-4.0 with upstream MIT notices preserved.

- [#108](https://github.com/elearningplugins/briansjobsearch-mcp/pull/108) [`e4c6955`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e4c69558de63b71f1cebf5cec8ae07de030e0251) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Releases are now cut by Changesets: merging to `main` opens a release pull request, and merging that tags the commit and creates the GitHub release.

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.4.0] - 2026-09-14

### Added

- The Wellfound `/role/` browse crawl runs as a default leg of `find_jobs` and
  of every sweep, additive to the `site:wellfound.com` query that missed a live
  posting fourteen hours old. Pacing, caps and rate-limit handling are
  preserved; a direct search runs a bounded shape of it and says what it did
  not read. (#73)
- Per-leg status on a long run: `pending`, `running`, `complete`, `capped`,
  `failed` or `skipped`, with requests, candidates, jobs and rate limiting.
  `capped` is the distinction that matters — a leg that stopped against its
  budget is finished but not whole. A failing leg no longer fails the run.
  `sweep_results` also returns `search_id` beside `id`. (#74)
- Cross-leg deduplication resolves the same opening reached by several routes
  in favour of the first-party copy, publishing each logical posting exactly
  once so a caller polling with a cursor never receives it twice. (#76)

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


- Tier 3 distribution metadata: `server.json`, `SECURITY.md`, `RELEASING.md`,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub templates, Dependabot.
- Tier 2 prep: `SweepStore` wiring, `registerTools()` extraction, OAuth scope and
  data-retention docs.
- MCP `outputSchema` + `structuredContent` on all 16 tools (0.4.0).

### Changed

- The default tool listing is ten tools rather than sixteen, and `tools/list`
  is 54,362 bytes rather than 71,163 — about a quarter of the context a client
  spent before its first search. `deep_sweep`, `discover_bluesky`,
  `discover_hacker_news`, `discover_wellfound`, `refine_search` and
  `vendor_search` are internal legs a search now runs on its own; they are
  hidden from the listing and **remain callable by name**, so nothing that
  already calls one of them breaks. `BJS_ADVANCED_TOOLS=1` lists them again.
  A test budgets the tool count, the total payload and each description, so the
  surface cannot drift back. (#77, #59)
- `sources` is resolved through one route registry covering every way the
  server reaches a job, not just the web-search domains. `sources:
  ["wellfound"]` now means all of Wellfound rather than its search domain
  alone, and naming a platform still runs the catalog and board expansion for
  it. `list_sources` is derived from the registry and states what omitting
  `sources` covers, including why the aggregators are left out. (#72)
- Hacker News and Bluesky board discovery run on a refresh cadence instead of
  once per search, and both now probe a board before learning it. The boards a
  refresh learns enter the next search, which the run says rather than implies.
  `BJS_BOARD_REFRESH=off` disables it; `BJS_BOARD_REFRESH_TTL_MS` sets the
  cadence. (#75)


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

- Sweeps that differ only by location are no longer coalesced. `location` lived
  in a runner closure, so it was absent from the stored input and the
  equivalent-sweep key, and a New York sweep returned Austin's Wellfound
  results. (#74)
- A verification rate limit no longer produces a complete Wellfound leg. That
  path resolves with rejected URLs and a warning rather than throwing, so a run
  whose every posting was blocked reported completion; `verify_jobs` now
  reports `blocked` and the leg reads it. (#73, #74)
- One vendor platform's page cap or failure no longer corrupts the other's
  lifecycle. Aggregate completeness is computed from the final per-platform
  states, and only global budget or request-cap stops apply to every platform.
  (#74)
- A short final SmartRecruiters page is not reported as capped: only a page the
  platform actually filled means another exists. (#74)
- `sources` is normalized once at the input boundary, so routing and execution
  can no longer read different lists — `" SmartRecruiters "` selected a route
  that then ran no request and sat pending for the whole sweep. (#72)
- A byte-truncated `sweep_results` page and the instruction beside it quote the
  same cursor. The payload used slot positions while the sentence still said
  `since + shown`, so a caller following the words re-fetched a job the payload
  had handed over. (#74)
- A catalog leg that fails late reports the coverage it reached instead of
  overwriting it with zeroes. (#74)
- Wellfound failure is tracked rather than inferred from status-0 pages: a
  discovery that threw, a verification that threw after pages read fine, and a
  non-429 error status are all failures now, where each was reported complete.
  (#73, #74)
- `find_jobs` asks the cross-company index only for the platforms named.
  `sources: ["smartrecruiters"]` queried Workable too and filtered afterwards,
  which cannot undo the requests or the boards learned. (#72)
- Reaching the vendor three-page cap is reported as not exhausted, per platform
  and in aggregate. (#74)
- A full sweep threads `location` into the Wellfound browse leg, which the
  filter contract already claimed it did. (#73, #76)
- `catalog` and `expand-boards` are no longer published as `sources` tokens.
  `sources` is a vocabulary of platforms and those are stages every selected
  platform goes through, so naming one promised a filter nothing implements —
  it reached the catalog sweep as a platform filter and sliced to nothing, and
  `find_jobs` rejected it as an unknown source. `list_sources` now publishes
  `source_tokens`, exactly what `sources` accepts. (#72)
- Wellfound no longer starts a browse page after its budget expired. The check
  ran before the 1.2-second inter-page gap but not after it, so a call just
  inside its budget slept and then started a 20-second request past the
  deadline the budget exists to respect. (#73)
- Refresh cost records requests attempted rather than requests that answered,
  with `succeeded` reported separately; Bluesky counts a request that throws.
  (#75)
- An unparseable `BJS_BOARD_REFRESH_TTL_MS` falls back to the documented 24-hour
  default instead of producing `NaN`, which left every source permanently stale
  and put a non-finite `ttl_ms` against a numeric output schema. (#75)
- Byte-truncated `sweep_results` pages resume at the slot they showed rather
  than at a count of jobs shown. Merging retires slots, so cursor space is
  larger than the job count, and a page beginning after a retired slot could
  hand back a job the caller already had. (#74, #76)
- A Wellfound 429 is recorded as a 429. `httpFetch` throws for a rate limit
  rather than returning the response, and the catch recorded every throw as an
  unreachable page, so a real refusal was reported as an outage. (#73)
- Wellfound reports bounded coverage. Discovery truncates the planned browse
  pages to a cap and a budget can stop it earlier, and neither was represented
  anywhere, so a leg that left roles unsearched was marked complete. It now
  carries planned/read counts and why it stopped, and the leg is capped
  whenever it read fewer pages than the roles asked for. (#73, #74)
- A board refresh where nothing answered is recorded as a failure. Both
  discoverers absorb individual query and feed failures into warnings and
  resolve normally, so a total outage was stored as a success and held current
  for the full TTL, suppressing recovery. (#75)
- A Wellfound outage is no longer reported as a completed search. A browse page
  whose request never completed is recorded as `status: 0` and the crawl carries
  on, so an offline platform returned zero jobs, no warning and a complete leg.
  Unreachable pages are counted, warned about, and mark the leg failed (none
  answered) or capped (some did not). (#73, #74)
- A malformed board-refresh state file can no longer fail a sweep. Every
  persisted field is validated and an invalid record discarded — `{"hacker-news":{}}`
  is valid JSON that reached `new Date(undefined).toISOString()` — the schedule is
  written through a temp file and renamed, and reading it sits inside a failure
  boundary. (#75)
- Incremental dedupe merges slots when a later record proves two published rows
  are one posting. It stopped at the first matching key, so a record carrying
  one row's URL and another's identity left both published where the batch
  pipeline collapses them. A retired slot becomes a tombstone rather than being
  removed, so cursors keep their meaning. (#76)
- The route registry said the Wellfound leg ignores `remote`, `freshness_hours`
  and `exclude`, which `list_sources` and `sweep_filter_contract.legs` then
  published — the opposite of what the leg does. (#72, #73)
- The Wellfound leg now applies `remote`. It was merged into results
  unfiltered, so `remote: false` could return remote postings and `remote:
  true` on-site ones — contradicting the sweep's own filter contract. (#73)
- `hacker-news` and `bluesky` are no longer offered as `sources` tokens. The
  registry said naming one selected that route; the sweep never ran a selected
  discovery route, it refreshed whatever was stale, so the token promised
  control it did not have. They are marked cadence-only, and naming one now
  says so rather than being ignored. (#72, #75)
- Index legs report their own numbers. One aggregate was copied onto both
  platforms, so SmartRecruiters failing while Workable answered was reported as
  SmartRecruiters complete, carrying Workable's jobs and the combined request
  count. (#74)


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

[0.4.0]: https://github.com/elearningplugins/briansjobsearch-mcp/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/elearningplugins/briansjobsearch-mcp/releases/tag/v0.2.0
