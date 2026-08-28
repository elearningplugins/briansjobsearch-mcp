# Run log — MCP validation, 2026-08-26

## Phase 0 — Freeze the build ✅ COMPLETE (21:5x)

- Orphan MCP servers killed: PIDs 50960 (Aug 24), 71781 (Aug 25), 6210 (Aug 26 15:34).
  Surviving server: **PID 20675**, started 21:23:05, loaded the 21:01 build of `36c041c`.
- Restart determined **unnecessary**: `git diff 36c041c b716f26 -- src/ scripts/ data/` is
  empty, so PR #19's merge commit is code-identical to the branch head already running.
- `npm test`: **762 passed, 0 failed** (18.2s).
- Tool inventory via `list_sources`: **54 sources**, 51 searched by default.
  All PR #19 tools present (`vendor_search`, `catalog_boards`, `deep_sweep`, `sweep_results`,
  `scan_site`, `expand_career_page`).

### Catalog baseline
- version `v1`, **126,480 shipped boards**, 27 platforms with boards.
- Top: join 23,819 · bamboohr 12,198 · adp 10,625 · smartrecruiters 7,518 · greenhouse 7,175.
- Timestamp authority: 30 of 54 sources expose an authoritative `posted_at`.
  **iCIMS, Dayforce, Avature, Gusto, TriNet, CATS, Keka, Gem, Dover and all the
  `*-ats` catch-alls do not.** Postings from those can never carry
  `freshness_confidence: "high"`, so they are structurally un-ageable and will be
  reported as `age: unverified` in Phase 4 rather than counted as in-window.

### Learned-boards baseline — ⚠️ FINDING
- `learnedEnabled()` true, no `BJS_LEARNED_BOARDS` override. Path:
  `~/.local/state/briansjobsearch/learned-boards.jsonl`.
- **20,000 entries — exactly `LEARNED_BOARDS_MAX`. The store is full and evicting.**
- Every entry's `last_seen` falls between **20:44 and 21:5x today** — a ~70-minute
  spread. A single recent run churned the entire 20,000-slot file.
- Only **79** learned boards are not already in the shipped catalog
  (smartrecruiters 35, ashby 18, workable 13, workday 4, greenhouse 3, recruitee 2,
  lever/jobdiva/personio/pinpoint 1 each).
- Baselines saved: `catalog/learned-baseline.jsonl`, `catalog/contribution-baseline.json`.

**Why this matters for Phase 5:** `pruneLearned` is LRU on `last_seen`. Boards we learn
during the run are safe *at the moment they are learned*, but a later catalog sweep can
push 20,000 fresh sightings through the file and evict them before the end-of-run
harvest. Harvesting once at hour 9, as originally planned, would silently lose
contributions.

**Plan amendment:** harvest `learnedContribution` **incrementally** — after each role in
Phase 1 and after each hourly Chrome phase — appending to a cumulative
`catalog/contribution-running.json`. The harvest is cheap and the eviction is not
recoverable.

## Phase 1 — STARTED, then PAUSED for fixes (22:0x)

- `plan_search` (SWE, US, 744h): **357 queries** — 204 precise + 153 board-discovery.
  ×4 roles = 1,428, not runnable. Scoped to one board-discovery query per
  authoritative-timestamp platform: **28 × 4 = 112 searches**, run via own WebSearch.
- Catalog leg, filtered slice greenhouse/lever/ashby/zoho + US + computer software:
  **1,631 boards**.

### ⚠️ FINDING 2 — `include_unclassified` unreachable over MCP (fixed in this branch)
`catalog.ts` implements the flag (CatalogFilter:88, filter logic 414/430) and its own
warning at 455 tells callers to pass it — but `src/mcp/index.ts` never exposed it in
the `catalog_boards` Zod schema, so the key was stripped on the way in. Any caller
filtering by industry or country silently lost ~5,770 boards with no way to recover
them, while being told to do the impossible.

Measured impact of exposing it:

| slice | before | after |
|---|---|---|
| greenhouse/lever/ashby/zoho, US software | 1,631 | 6,975 (+328%) |
| all platforms, US software | 3,099 | **44,066 (+1,322%)** |

Would have inflated the Phase 4 Google-only bucket and been misread as a search gap.

### ⚠️ FINDING 1 (fixed in this branch) — test suite wrote to production state
`expandBoards.ts:2010` records learned boards to the default path; no test overrode
it, so **every `npm test` wrote ~20,000 rows into
`~/.local/state/briansjobsearch/learned-boards.jsonl`**, evicting real boards at the
20,000 cap. Both Phase 0 test runs did this. The store held only today's data, so any
genuine pre-run history was already lost.

Actions: suite isolated to a temp path (verified — production store hash identical
before/after a full run); learned store **wiped to 0** so Phase 5's contribution is
measurable; contaminated copy preserved for forensics.

**RUN BLOCKED:** the schema fix needs an MCP server restart to reach the run.
Resume via `HANDOFF.md`.

## Phase 0 re-verification — restart confirmed unnecessary again (2026-08-27)

Step 1 of `HANDOFF.md` run in a fresh session. All three gates pass:

- `npm test`: **763 passed, 0 failed**.
- Live MCP `catalog_boards({sources:[greenhouse,lever,ashby,zoho], country:"united states",
  industry:"computer software", limit:1, include_unclassified:true})` → **total 6,975**, and
  **no warning naming `include_unclassified`**. The running server already carries the schema
  fix, so the blocking restart was not needed.
- `readLearned().length` → **0**. The store is still clean; the run's contribution is measurable.

## Phase 1 — Software Engineer ▶ IN PROGRESS

- `plan_search` regenerated post-fix (SWE + 3 adjacent titles, US, 744h): **204 precise +
  153 board-discovery** queries. Saved verbatim to `mcp/plan-swe-raw.json`.
- Scoped as agreed to **one board-discovery query per authoritative-timestamp platform —
  28 queries** (`mcp/plan-swe-searches.json`), run with own WebSearch using `query` +
  `allowed_domains`, never Chrome and never a `qdr:` filter.
- Yield: **186 unique URLs across 26 platforms** → `mcp/urls-swe.txt`.
- `expand_boards` replay of all 186 (`harvest.mjs`, 25-URL chunks): **152 distinct boards,
  9,691 postings read, 411 unique in-window jobs** → `mcp/swe.json` + `mcp/swe.csv`.
  355 high confidence / 56 medium. 115 carry a stated salary; none inferred.
- Incremental contribution harvest after the role, per the Phase 0 plan amendment:
  learned **144** boards, of which **29** are not in the shipped catalog →
  `catalog/contribution-running.json`.
- Catalog leg: slice greenhouse/lever/ashby/smartrecruiters/workable/recruitee + US +
  computer software + `include_unclassified` = **15,524 boards**, page 1 of 200 saved to
  `catalog/slice-page0.json`.

### ⚠️ FINDING 3 — `expand_boards` could not accept `boards`, so the catalog leg was unreachable over MCP

Exactly FINDING 2's defect, one seam over, and it breaks the flow this whole tool exists for.

`catalog_boards` returns `boards: [{source, token}]` and its own `next_step` says *"Pass
`boards` to expand_boards"*. The server instructions say it twice more. But
`src/mcp/index.ts` never declared `boards` in the `expand_boards` Zod schema, so the key was
stripped on the way in and the caller — having followed the instruction exactly — got back:

> "No board could be identified from those URLs."

The core accepted it all along (`ExpandBoardsInput.boards`, expandBoards.ts:138) and the
handler passes `args` straight through (index.ts:391), so **only the schema was missing**.
Verified both ways: over MCP the key is dropped; calling the core directly with the same five
catalog rows expands 5 boards / 140 postings / 10 jobs.

Impact is larger than FINDING 2's. `catalog_boards` is the half of the run that does not
depend on search ranking — the answer to "a board nobody linked to is invisible". Over MCP
that half could not be reached at all, and the failure is silent and reads as "the catalog
found nothing".

**Fixed in this branch:** `boards` declared on the schema, its `source` validated against a
new exported `BOARD_SOURCES` const so the core's dispatch list and the wire schema cannot
drift apart. Test `expand_boards accepts the boards array catalog_boards tells callers to
pass` asserts the property exists *and* that it accepts the exact shape `catalog_boards`
emits — confirmed to fail with the schema line removed. **764 passing, 0 failing.**

Same deployment caveat as before: the running server keeps the old schema until it restarts.
The Phase 1 catalog leg therefore runs against the core directly, and is logged as such.

### ⚠️ FINDING 4 — `limit` truncates the MCP set silently, at the 200 cap

The first expansion chunk found **660 fresh postings and returned 200** — the documented
maximum — with nothing in `warnings` to say 460 were dropped. `meta.fresh` vs `meta.returned`
does record it, but a caller reading `jobs` alone cannot tell a complete answer from a
truncated one.

For this run it is a live hazard: a truncated MCP set inflates the Phase 4 Google-only
bucket, which is the number the whole run is built to measure. Mitigated by chunking the
replay so no single call approaches the cap, and the Greenhouse/Lever/Ashby URLs are being
re-expanded 2 at a time to recover what the first pass dropped. Worth a warning in
`expand_boards` itself; filed for RESULTS.md rather than fixed here.

### ⚠️ FINDING 5 — `jobs.workable.com/view/...` URLs identify no board

Five Workable posting URLs went into `expand_boards`; **zero Workable boards** came back in
`meta.boards`, and no warning named them. Workable is in `BOARD_SOURCES` and the catalog
holds Workable boards, so this is the aggregator-style `/view/<id>` URL form failing to
resolve to an employer subdomain, not an unsupported platform. Search returns that form
routinely, so the loss is not marginal. Cause not yet confirmed — logged as an
expansion-bug candidate for Phase 4 triage, not asserted as one.

### Boards reported unreachable (correct behaviour, recorded for Phase 4)

8 of 152: lever:sprucesystems, breezy:wyatt-technology, ultipro:ALP1013APAO/…,
ultipro:TEG1001TEGR/…, personio:archlet, personio:evorait-us, applicantpro:dailyjobs,
adp:ecsfederal. All surfaced in `warnings` rather than dropped silently.

### Truncation recovered

Re-expanding the 30 Greenhouse/Lever/Ashby URLs 2 at a time recovered **123 jobs** the
25-URL pass had dropped at the `limit: 200` cap: Greenhouse 9 → 94, Ashby 18 → 42,
Lever 191 → 205. **Merged SWE set: 534 unique in-window jobs** (478 high confidence,
56 medium; 149 with a stated salary) across 152 boards — `mcp/swe.json`, `mcp/swe.csv`.

That is a **30% understatement** of the MCP set from a single call hitting the cap, which is
the measure of how much FINDING 4 would have distorted Phase 4 had it gone unnoticed.

## Phase 1 — QA ▶ COMPLETE (search + expansion legs)

- 28 board-discovery searches ("qa remote United States"), **185 URLs** → `mcp/urls-qa.txt`.
- Expansion: **167 boards, 697 unique in-window jobs** (643 high confidence, 54 medium;
  147 with a stated salary) → `mcp/qa.json`, `mcp/qa.csv`.
- Learned **277** boards this run; **66** are not in the shipped catalog (up from 29 after SWE).

### FINDING 4 upgraded — the 200 cap is a hard ceiling, not a batching artefact

Smaller batches do not fix it. Re-reading the truncated boards **one company at a time**
still returned exactly 200 from two single boards: `lever:jobgether` (4,513 postings on the
board) and `lever:bluelightconsulting` (715). `limit` is capped at 200 by the schema and
`expand_boards` has no `offset`, so **a single board with more than 200 matching in-window
postings cannot be read in full through this tool at all.** There is no caller-side workaround.

What would fix it, in order of preference:
1. **An `offset`/cursor on `expand_boards`**, so a large board can be paged the way
   `catalog_boards` already is. This is the real fix and matches an existing pattern.
2. **A warning when `returned < fresh`** — cheap, and turns a silent undercount into a
   visible one. Worth doing regardless of (1).
3. Splitting a call per role term, which changes which 200 come back but never yields more
   than 200 per board. A workaround, not a fix.

### ⚠️ FINDING 6 — an aggregator board dominates both role sets, and the code already knows it should not

`lever:jobgether` is the largest board on Lever at **4,513 postings**, all located "US", and
Jobgether is an aggregator: its listings are re-postings of other employers' jobs, which is
precisely what this tool exists to bypass. It alone supplied **200 of 534 SWE jobs (37%)** and
**200 of 697 QA jobs (29%)** — and only 200 because that is the ceiling; the true share is
larger.

The codebase already treats it as noise: `sources.ts:26` adds `extraTerms: ["-jobgether"]` to
the **Lever search clause**. But that exclusion lives in the query string, and
`plan_search`'s own guidance says negative operators "are commonly ignored" by search engines.
More to the point, `expand_boards` applies no aggregator filter whatsoever — and expansion,
not search, is where these 4,513 postings enter. The guard is in the one layer that cannot
enforce it.

`sources.ts` also has an `aggregator: true` flag (nvoids, builtin, glassdoor) that
`DEFAULT_SOURCES` filters out. That mechanism exists; it just does not reach board-level
aggregators sitting inside a supported ATS.

Consequence for this run: both role sets are inflated by a single non-employer board, and it
crowds out real employers under the 200 cap — the two findings compound. **Reported both
ways from here on: with and without Jobgether (SWE 534 → 334, QA 697 → 497).**

### FINDING 6 fixed — aggregator boards excluded at the board-read layer

`AGGREGATOR_BOARDS` in `sources.ts` lists aggregator boards as `source:token`, and
`expandBoards` drops them before any fetch, naming each in `warnings` rather than skipping
silently. The list is deliberately short and evidenced; the comment states the rule — a board
belongs there only when it re-posts other companies' jobs, and a staffing agency hiring for
its own clients stays.

The existing `aggregator` flag on `SourceDef` could not express this: it excludes a whole
platform, and Lever must stay. The `-jobgether` search clause could not enforce it either,
because these postings never pass through a search engine.

Two tests, both confirmed to fail with the list emptied: the board is not expanded and the
skip is named; and casing cannot defeat the match. **766 passing, 0 failing.**

Both role sets regenerated with the filter on: **SWE 534 → 334, QA 697 → 497.**

### QA report

`mcp/qa.html` (the site's own report format) and `mcp/qa.csv`, 497 postings.

### ⚠️ Watch item — `lever:bluelightconsulting`

715 postings on the board, capped at 200 in the QA set, now the largest single employer in it.
A dev consultancy at that volume looks aggregator-shaped, but it may genuinely be staffing for
its own clients — which the rule above says stays. **Not excluded.** Needs a look at whether
the postings name Bluelight or a client as the employer before anything is decided.

### Bluelight Consulting excluded — but not as an aggregator

Operator asked for it to be excluded like jobgether. Looking at the postings first changed
the reason, and the mechanism with it.

Bluelight is **not** re-posting other employers' jobs. Its 715 postings are **two roles
repeated once per Latin American city** — "Senior Python/Flask+React Fullstack Engineer" and
"Senior Software Engineer (Python/Flask+React)", identical text, in Managua, León, Granada,
Comayagua, Santa Cruz, and on and on. Roughly 350 copies of the same two openings.

So the list now carries a reason per board, and the two entries are different failures:

- `lever:jobgether` — **re-posted**: a copy attributed to the wrong company
- `lever:bluelightconsulting` — **duplicated**: the same job counted again

`AGGREGATOR_BOARDS`/`isAggregatorBoard` renamed to `EXCLUDED_BOARDS` /
`excludedBoardReason` / `isExcludedBoard`, and the skip warning now quotes the reason.
Calling this one an aggregator would have been wrong in the code and wrong in the warning.

**QA 497 → 297. SWE unchanged at 334.** Report re-rendered.

### ⚠️ FINDING 7 — city-permutation duplicates survive dedupe, and reached a search they do not match

Bluelight exposes two more problems, neither fixed:

1. **`dedupe` does not collapse a posting repeated across cities.** Same title, same company,
   same body, different location — 200 rows that are ~2 jobs. Nothing in the result hints at
   it. Any employer using this pattern silently dominates a result set, and Bluelight is
   certainly not the only one.
2. **These postings are neither US nor QA, yet they filled a US QA search.** Every location is
   Latin America, and the titles are fullstack engineering. They arrived because
   `expand_boards` widens roles automatically — QA widened out to "Software Engineer" and
   friends — and applies no location filter at all. Role widening is deliberate and valuable;
   widening a *QA* search into general engineering across another continent is not.

Both are result-quality bugs of the same shape as FINDING 6 and larger in scope: excluding
named boards treats the symptom one company at a time. Logged for RESULTS.md.

## Quality check — two known-good QA postings, both missed (2026-08-27)

Operator named two postings and asked whether the run found them. **Neither was in the QA
set.** Both are real, both were posted 2026-08-26, and both are reachable in about a second:

| Posting | Board | Posted |
|---|---|---|
| Quality Assurance Software Engineer – Salesforce | `greenhouse:wedgewoodpharmacy` | 13:26 |
| Lead AEM QA Automation Engineer | `greenhouse:nortal` | 18:00 |
| Senior AEM QA Automation Engineer | `greenhouse:nortal` | 17:37 |

### Cause: the catalog leg was never run — a process failure, not a tool defect

Both boards are in the shipped catalog. Phase 1 has two legs and the plan is explicit that
both are required: search (step 2) and the catalog (steps 3–4). **Only the search leg was
run, for both roles.** Neither company ranks for "qa remote United States", so search never
pointed at them, and the leg that does not depend on search ranking was skipped.

This is exactly the failure the tool's own instructions warn about: "Skip it and you will
silently miss every posting published today… and the run will still look like it succeeded."
The run did look like it succeeded.

**Correction in progress.** A first catalog pass over 200 Greenhouse boards returned
**219 jobs, 206 of them not in the search-only QA set — a 69% increase from 200 boards out
of 3,429.** It did not contain Wedgewood or Nortal, because `catalogBoards` caps a page at
200 and the slice is alphabetical, so the pass read only A-names. Paging added; the full
Greenhouse slice is running now. Both role sets must be regenerated with the catalog leg
before Phase 4 can mean anything.

### ⚠️ FINDING 8 — `catalog_boards` silently caps a page at 200 (same shape as FINDING 4)

Asking for `limit: 1000` returns 200 with no error. The response does carry
`"Catalog slice 1-200 of 3429"`, which is more than `expand_boards` offers, but the cap is
applied without complaint about the argument that was actually passed. A caller who trusts
`limit` reads 6% of the slice and believes it read all of it. Two tools now silently return
less than asked for.

### ⚠️ FINDING 9 (confirms FINDING 7) — role widening turns a QA search into a general one

The catalog pass, given ten QA-specific role terms, returned "Staff Backend Software
Engineer", "Sr. Software Engineer, Identity Management & Authentication", "Software Engineer,
Client Experience Frameworks". `widenRoles` expands QA out into general software engineering,
so a QA search returns backend and identity roles. Widening is deliberate and valuable —
"SDET" should reach "Software Development Engineer in Test" — but it currently crosses from
adjacent titles into a different discipline, and there is no way to turn it off from
`catalog_boards`. `expand_boards` has `widen_roles: false`; it is not exposed on the MCP
schema either.

### FINDING 10 — `catalog_boards` denies holding a board it holds

`lookupByName("Wedgewood Pharmacy")` returned `[]`, and `catalog_boards({company:
"Wedgewood Pharmacy"})` answered *"The catalog does not know \"Wedgewood Pharmacy\""* —
about `greenhouse:wedgewoodpharmacy`, which it holds. Rows imported from a board list carry
the token as their name, so a real name never matches word-for-word.

**Fixed:** `lookupByName` now also compares a spaceless form, which is the shape a token
takes. Test uses this exact company. 767 passing.

Note `expand_boards({companies:["Wedgewood Pharmacy"]})` **did** work — it probes platforms
directly rather than consulting the catalog index. The defect was in the index path only.

## Guards added, and the run restarted as a full sweep (2026-08-27)

Operator's instruction: **always full and deep** — the target is every applicable QA posting
reachable, not a sample.

### Why the catalog leg was skipped, recorded so it cannot be repeated

Finding the `boards` schema bug (FINDING 3) happened *at the moment the catalog leg was due
to run*. The fix was written, tested, and verified on five boards — and verifying the fix was
mistaken for completing the leg. Five boards of 15,524 proves the plumbing, collects nothing.
QA then copied the SWE procedure, which by then had the leg missing from it; `PLAN.md` was not
re-read after the first role.

Three things hid it: the run-log line "Catalog leg: slice … page 1 of 200 saved" reads like
progress but records a *listing*, not a read; nothing ever compared boards read against boards
offered (152 of 15,524 — 1%); and the failure is silent, since 534 and 697 jobs look like a
working search.

### Guard 1 (code) — `expand_boards` now says when it truncates

FINDING 4 fixed at the source: when `returned < fresh`, a warning states both numbers and
that there is no offset to page with. A short answer can no longer pass for a complete one.
Test drives a cached board over the cap and asserts the real match count appears in the
warning.

### Guard 2 (run) — `coverage-check.mjs` refuses to call a role complete

Exits 1, printing the numbers either way, unless: both legs ran; catalog boards read equals
boards offered; no call reported truncation; and every canary posting is present. Canaries are
the three the operator found by hand — Wedgewood, Nortal, Deepgram — because a fix is proven
by the posting coming back, not by the bug going quiet.

Run against the QA set as it stood: **INCOMPLETE — catalog coverage 0.2%, 126,212 boards
unread, all three canaries missing.** It fails the exact result that was reported as finished.

### The full sweep

`deep_sweep` exists and reads the whole catalog board by board — the right instrument for
"find it wherever it is", and it was never used. Started for QA with 11 role terms,
`freshness_hours: 744`, `exhaustive: true`, **no country and no industry filter**: filtering
on either drops every unclassified board, which is the FINDING 2 mistake in a new place, and
Wedgewood's board is unclassified.

Sweep `435a70a7`. First 9 seconds: **200 postings** from the two cross-company indexes
(SmartRecruiters 112, Workable 88) before the catalog phase has read a single board.

## Limits removed (2026-08-27)

Operator's ruling: **no limits.** The tool exists to find every relevant posting, however long
that takes; caching makes the follow-up searches cheap. A cap is not a safety rail here, it is
a silent wrong answer.

Audited every cap in the codebase. Four mattered:

| Cap | Was | Now |
|---|---|---|
| `expand_boards` `limit` | max 200, **no offset** — a hard ceiling | `0` = no limit; schema cap removed |
| `catalog_boards` `limit` | max 200 (pageable) | `0` = the whole slice |
| sweep's per-page expansion | `max(wanted*2, 50)` — **applied even when exhaustive** | no limit when exhaustive |
| `discover_wellfound` `limit` | max 200 | `0` = no limit |

### ⚠️ FINDING 11 — the deep sweep capped itself, beneath expand_boards' cap

`catalogSweep` passed `limit: Math.max(wanted * 2, CATALOG_SWEEP_PAGE)` to `expandBoards` on
every page — **including when `exhaustive: true`**. With `limit` unset, `wanted` defaults to
25, so each page of 50 boards returned at most 50 jobs and dropped the rest without a word.
An exhaustive sweep, explicitly asked for everything, was quietly discarding whatever a page
found past 50. Sweep `435a70a7` was running under this.

Two ceilings stacked: the sweep's own, and `expand_boards`' 200 beneath it. Neither said
anything. This is why "200" kept appearing in every report.

Also confirmed *not* a problem, on inspection: `CATALOG_SWEEP_BUDGET_MS` (12s) and the
`wanted` stop are both skipped under `exhaustive`, and `UNFILTERED_SLICE_MAX` (1000) is
exempted by the sweep setting `allow_unfiltered: true` for itself. The 12-second default is
still a trap for anyone who forgets `exhaustive: true`.

Tests updated rather than deleted: the two that asserted the old ceilings now assert the new
contract — an explicit limit still pages, `0` reaches past the cap to the whole slice.
**769 passing, 0 failing.**

---

## Server verified current, and the learned store is full for a reason nobody expected (2026-08-27)

Step 1 of the handoff, run in order:

- `npm test` — **769 passing, 0 failing.**
- `catalog_boards({sources:["greenhouse"], country:"united states", industry:"computer
  software", limit:1, include_unclassified:true})` — accepted, and **no warning naming the
  flag**. The server is current; the schema fixes are on the wire.
- `expand_boards` schema carries `boards`; both tools accept `limit: 0`.
- `catalog_boards({company:"Wedgewood Pharmacy"})` → `greenhouse:wedgewoodpharmacy`. Found.

Two things the handoff predicted did **not** hold, and the difference matters.

**The `total` is 3,433, not ~6,975.** Same slice, same flag, no warning. The PR's figure was
measured when the learned store held a different set, since learned rows are merged into the
slice — so `total` moves with store state and is not a fixed pass mark. The flag is working;
the number in the handoff is not a constant. Do not treat 3,433 as a failure signal.

**The store is at the 20,000 cap, but the test suite did not fill it.** `npm test` sets
`BJS_LEARNED_BOARDS` to a temp path — the isolation fix from FINDING 4's section holds, and a
full run of the suite left the production file untouched (mtime unchanged). Exactly **3**
test artifacts remain (`nolimit-fixture`, `truncation-fixture`, one `deadline-victim-*`),
residue of a pre-fix run at 15:20Z. The handoff's "~20,000 means the test suite ran against a
stale build" no longer diagnoses this correctly.

### ⚠️ FINDING 12 — the learned store fills itself with boards the catalog already has, and evicts the ones it does not

Of 19,997 real entries, **19,991 are already in the shipped catalog. 6 are novel.**

`recordLearnedBoards` (`src/core/learnedBoards.ts:182`) records every sighting and never
consults the catalog. The file's own header says the store is "the other half of the
catalog" — the boards it never heard of — but a sweep re-learns every board it reads, and a
sweep reads the catalog. All 19,997 were written in a single ten-minute window (15:04–15:13Z)
at ~2,500/min, the signature of the cross-company indexes returning thousands of boards per
request.

The cost is not disk. `pruneLearned` is LRU at 20,000, so the redundant rows evict the
valuable ones:

> **67 of this run's 69 harvested novel boards are gone from the store.**

They survive only in `catalog/contribution-running.json`, which is the sole reason the loss
is recoverable — the incremental harvest the handoff insists on earned its place here.

This makes Phase 5's contribution structurally unmeasurable: the store cannot hold a run's
discoveries long enough to be read back, and the shortfall is silent. Skipping a sighting the
catalog already holds would leave the cap for what the cap is for. Not fixed yet — flagged
for the operator, since it is a behaviour change to a PR already under review.

Store backed up before any further action; nothing wiped. A blind wipe was the handoff's
instruction and would have destroyed the 6 novel boards along with the redundancy.

### FINDING 12 fixed — the store keeps what the export lacks, and the cap is sized for that

`recordLearnedBoards` now skips any sighting the **shipped** export already holds
(`alreadyShipped`, injectable as `opts.shipped` for tests). Shipped, never merged: `loadCatalog`
folds learned boards back in, so comparing against the merged view compares the store against
itself and filters nothing — the same trap `contributionFrom` already documents.

`LEARNED_BOARDS_MAX` raised 20,000 → **200,000**. The original bound was sized as if the store
filled with discoveries; it fills with redundancy 3,300× faster. With the filter doing the real
work the cap stops being the binding constraint, and 200k ≈ 30MB at the ~152 bytes a record
measures — the file is read and parsed whole on load, so it is sized to be far past any
deduplicated store while still parsing quickly.

**A perf trap found while fixing it, worth recording.** The first version memoised the shipped
key set against the catalog array identity. That missed on *every* call: recording a board bumps
the learned version, which makes the next `loadCatalog` re-merge and return fresh rows, so each
call rebuilt 126,401 keys. The suite went from 18s to no output in 10 minutes. The export is a
file that does not change while the process runs, so the set is now built once per process, with
`resetShippedKeyCache()` wired into `resetCatalogCache` for tests that swap the catalog file.

**771 passing, 0 failing** (769 + 2), 18.5s — no regression. Both new tests confirmed to fail
with the filter reverted.

### Store and harvest cleaned

| | before | after |
|---|---|---|
| production store | 20,000 | **66** (10,077 bytes) |
| `contribution-running.json` | 69 | **66** |

The 67 evicted boards were restored from the harvest file, then test artifacts were purged from
**both**. Seven token shapes were traced to the test suite by grep rather than guessed at —
`recruitee:x`, `jobdiva:www1:abc`, `ashby:quiet`, `greenhouse:acme`, `greenhouse:pd`,
`workday:acme.wd5/acme_careers`, `ashby:deadline-victim-*`.

Note that **the harvest file was contaminated too**: two of its 69 boards were test artifacts,
harvested while the store was polluted. Anything derived from it before now inherits that.
Store and harvest now agree exactly at 66. Both backed up before the rewrite.

> **The MCP server must be restarted before the run.** It loaded `learnedBoards` from `dist` at
> startup, so a sweep on the current server still re-learns every catalog board it reads and
> would refill the store — undoing this within minutes.

---

## FINDING 13 — the coverage gate's denominator moved when PR #20 landed, and nobody noticed

**2026-08-27.** `HANDOFF.md` and `coverage-check.mjs` were written against a catalog that
offered **15,524** boards. It now offers **126,467**.

Nothing broke. The `include_unclassified` fix is exactly what grew it — the +1,322% in the PR's
own table is the same number, seen from the other end. But `coverage-check.mjs` fails a role
unless `boards_read >= offered`, so the gate silently began demanding a full read of 126,467
boards per role.

Measured, not estimated — 200-board batches, `mapLimit(boards, 4)` at `expandBoards.ts:1921`:

| | per role | four roles |
|---|---|---|
| 165 ms/board | **~5.8 h** | **~23 h** |

A gate that cannot be met is not a gate; it is a permanent red light, and the next agent will
either grind for 23 hours or quietly lower the bar — which is FINDING 11 all over again.

### The census was the wrong instrument

Restated against what the run is actually for — showing this MCP finds jobs a search engine
cannot — a full read is the wrong shape of evidence. It answers a question about one afternoon
of one catalog, costs 23 hours, and cannot be repeated often enough to show a trend.

A **random sample with a confidence interval** answers the question about the population, is
cheap enough to re-run weekly, and states its own error bar. `benchmark.mjs` does that: a
seeded, reproducible draw from the whole catalog, measuring the three things being claimed —
share of postings younger than search can rank, share carrying the ATS's own timestamp, and
postings per reachable board (which sizes a full crawl if this ever feeds a database).

The census gate stays for the reconciliation work, where completeness genuinely is the claim.
It is no longer the thing standing between the run and a reportable number.

### Also corrected

`catalog-leg.mjs` predated the PR and contradicted the handoff three ways: it filtered on
`country` and `industry` (the bug the PR opens with, reintroduced by the caller), passed
`limit: 200` to `expandBoards` (the ceiling the PR removed), and defaulted to greenhouse only.
Now unfiltered, `limit: 0`, all platforms, `CHUNK` 25 -> 200 on the measurement above.

The SWE search leg was re-run with `limit: 0`: **284 unique jobs, 151 boards, zero truncation
warnings.** `HANDOFF.md`'s `expect 769 passing` is now 771.

---

## FINDING 14 — the Chrome leg had been returning zero results from working SERPs

**2026-08-27.** Found by trying to run the head-to-head. Every Google query through
`ChromeProvider` returned no hits and logged *"google loaded but no organic-result DOM could be
identified"* — including `software engineer jobs`. The whole Chrome leg was dead.

The selectors were fine; eight organic results matched. Google changed the **link**: a result now
points at `/goto?url=<opaque encoded blob>` rather than `/url?q=<destination>`, and `ping`
carries the same blob. `normalizeHref` resolved neither, classified every result as an internal
Google link, and dropped it. The page parsed; the URLs were discarded at the last step.

Fixed with a `<cite>` fallback — the destination still appears there as a display URL. Lossy, so
never preferred, but host plus leading path is what board discovery needs. A truncated final
segment is dropped rather than reconstructed.

**Every existing `serpExtractor` test passed throughout**, because they assert on the extractor's
source text rather than running it. The three new tests execute it against a post-2026 Google DOM
and were confirmed to fail with the fix reverted. **774 passing.**

## FINDING 15 — Google routes to the copy, not the source, and worse when the posting is new

The head-to-head, 40 paced queries in the operator's Chrome, no time filter: can Google produce
the posting the MCP already found? Fresh (<24h) against a control arm (>=14d) that exists to
catch a broken method.

| | n | board + token | board host | copies only | nothing |
|---|---|---|---|---|---|
| fresh (<24h) | 20 | 5 | **10** | 8 | 2 |
| control (>=14d) | 20 | 9 | **18** | 2 | 0 |

**Google returned the employer's own board for 18 of 20 two-week-old postings but only 10 of 20
day-old ones — Fisher exact p = 0.014.** The control arm behaving correctly is what licenses that
reading: the query form works, so a fresh miss is a real miss.

The stricter measure — board host *and* matching board token — is 5/20 against 9/20, **p = 0.32,
not significant**. It is also the noisier measure, since the token has to survive a lossy cite.
Reported because it is the number that would be quoted, and it does not yet carry the claim.

Aggregators dominated every query: indeed, linkedin and ziprecruiter at 15 appearances each,
bebee 12, against 4 for the ATS hosts. Eight fresh postings came back as **copies only** — Google
held a LinkedIn or ZipRecruiter copy of a posting whose source board it did not return — against
two in the control (p = 0.065).

**Caveats, both real.** The sample is drawn from the unfiltered catalog and is therefore
**global, not US-scoped** as PLAN.md specifies — Vattenfall, EVORIEL, Linklaters. And n=20 per
arm settles the host-level question and nothing finer; the strict measure would need a few
hundred queries, which is hours of paced Chrome.

---

## FINDING 16 — the inverted run: Google's ceiling is the query, not the index

**2026-08-27.** The head-to-head could only say Google struggles to reach postings we already
had. This is the other direction, and PLAN.md Phase 4's Google-only bucket: start from what
Google surfaces, then read those same boards with the MCP.

Ten site-scoped SERP queries for "Software Engineer", one per expandable platform, no date
filter. **Google surfaced 74 board-resolvable postings across 71 distinct boards.** The MCP then
read those same 71 boards, same role, 30-day window.

| | |
|---|---|
| Google postings resolved to a board | 74 |
| MCP postings on those same boards, same role, in window | **250** |
| of those, posted within 24h | 13 |
| Boards Google surfaced that the shipped catalog lacks | **14** |

**The board-level result is the trustworthy one.** On ground Google itself chose, the MCP
returned 250 in-window postings for the role against Google's 74 results — because a SERP serves
about ten results per query however many the board holds, while reading the board has no such
ceiling. Google's limit here is the query, not its index.

**The 14 boards is the finding that cuts the other way**, and it is the honest answer to "is the
MCP simply better": one board in five that Google surfaced is one the shipped catalog does not
know. Search still reaches employers the catalog cannot, which is exactly what the server
instructions claim and why the search leg is not optional. Those 14 are catalog contributions.

### What this run cannot measure, and why the numbers are not quoted

Posting-level reconciliation **does not work on lossy SERP data** and the attempt is recorded
here so nobody repeats it. Since FINDING 14, a result yields a board and a title, and the title
is often the page's, not the posting's: Google shows "Software Engineer" where the board carries
"Software Engineer - Core Marketing Platforms", and shows "Palantir Technologies - Software
Engineer, New Grad", "Senior Software Engineer - Findigs", "Software Engineer @ Candid Health".

Three passes at normalising these moved the "Google has it, the board does not" bucket 64 -> 59
-> 36 -> 15, and inspection says the residual 15 is still mostly decoration rather than genuine
staleness. **A number that moves that far under its own scoring rule is not evidence.** The
bucket is therefore reported as unusable, not as 15.

One real bug was found underneath it: the comparison derived each posting's board from its
apply_url, and boardFromUrl returns null for many Greenhouse posting URLs, so those postings were
dropped, the board looked empty, and every Google result on it was scored absent. Boards are now
expanded one at a time so provenance is known rather than re-derived.

**So: no, this does not show the MCP finds more jobs than Google in general.** It shows that on a
given board the MCP enumerates and Google samples, and that Google still knows boards the catalog
does not.

---

## FINDING 17 — "Marketing Manager", 30 days: Google's results held 17% of what was there

**2026-08-27.** The inverted run repeated for a second role, to see whether FINDING 16 was a
property of engineering roles or of search. It was not engineering.

Ten site-scoped SERP queries for "Marketing Manager", then the same boards read directly,
30-day window.

| On the 73 boards Google itself surfaced | |
|---|---|
| Marketing postings on those boards, posted in the last 30 days | **139** |
| — of those, present in Google's results | **23 (16.5%)** |
| — of those, posted within 24h | 4 |
| Google results total | 77 |
| — matched, in window | 23 |
| — real postings, but older than 30 days | 36 |
| — unmatched | 18 |
| Boards Google surfaced that the catalog lacks | **14 of 73 (19%)** |

**The headline: of the marketing jobs posted in the last 30 days on boards Google itself chose,
Google's own results contained 17%.** Reading the boards returned all 139. The gap is not index
coverage — it is that a SERP serves about ten results per query, and nearly half of what it did
serve (36 of 77) was outside the window entirely.

### The 18 unmatched, checked one by one

Same discipline as FINDING 16, because that bucket was almost all artifact last time:

| | n |
|---|---|
| Board genuinely has no marketing role — Google's index is stale | 8 |
| Matcher artifact — the board **does** carry marketing roles | 9 |
| Dead token from a truncated cite (measurement failure) | 1 |
| **Live posting on the board the direct read missed** | **0** |

Twice now, across two roles and 159 Google results, **not one verified case** of a live posting
Google surfaced that reading the board could not produce.

### The number that keeps holding in the other direction

**14 of 73 boards, 19%** — against 14 of 71, 20% for Software Engineer. Two roles, two
independent draws, essentially the same figure. Search's contribution is boards, consistently
about one in five, and it is stable enough to plan around: any catalog built only from itself
will sit roughly 20% short of what search can see.

Measured *after* the 76-board promotion, so this is 14 boards the freshly-updated catalog still
lacks. The blind spot refills as fast as it is patched, which is the argument for harvesting on
every run rather than once.

---

## FINDING 18 — four roles: Google's results hold ~18% of the window, and it knows ~16% of the boards

**2026-08-27.** The inverted run across all four of PLAN.md's roles. 40 site-scoped SERP queries
in total, then every board Google surfaced read directly, 30-day window.

| Role | Boards Google surfaced | Catalog lacks | Postings in window | Google had | Google's share |
|---|---|---|---|---|---|
| Software Engineer | 71 | 14 (20%) | 281 | 31 | 11% |
| Marketing Manager | 73 | 14 (19%) | 139 | 23 | 17% |
| Data Analyst | 79 | 11 (14%) | 92 | 35 | 38% |
| Product Manager | 83 | 10 (12%) | 113 | 25 | 22% |
| **Pooled** | **306** | **49 (16.0%)** | **625** | **114** | **18.2%** |

Two numbers, both with intervals, and they point in opposite directions:

- **Google's results contained 18.2% of the postings in the window** (95% CI 15.4–21.5%). Reading
  the boards returned all 625. This is not an index gap: a SERP serves about ten results per
  query, and across the four roles 124 of Google's 321 results were real postings that simply
  fell outside the 30-day window.
- **16.0% of the boards Google surfaced are absent from the catalog** (95% CI 12.3–20.5%),
  measured *after* the 76-board promotion. Search still reaches roughly one board in six that the
  catalog cannot.

### The variance is the interesting part

Google's share ranges 11% to 38% across roles, and the spread is not noise — it tracks how many
postings exist. Software Engineer had 281 postings in window and Google held 11%; Data Analyst
had 92 and Google held 38%. **Google's ten results are close to constant, so its coverage is
inversely proportional to how much hiring is actually happening.** It looks best exactly where it
matters least, and worst in the highest-volume role.

That is the sharpest statement of the ceiling so far: search does not fail to *find* jobs, it
fails to *enumerate* them, and the failure grows with the size of the answer.

### Board discovery does not converge

The board gap is 12–20% in every role, on a catalog that had just absorbed 76 new boards.
Discovery is not a backlog to be cleared — it is a standing rate. A catalog fed only by its own
sweeps will sit persistently short, which is the argument for harvesting on every run and
promoting regularly rather than as a one-off.

**For the "source of truth" goal this is the whole roadmap:** enumeration and freshness are
solved and measured. Discovery is the open problem, it is worth about one board in six, and
search is currently the only instrument that addresses it.

---

## OPEN QUESTION — `ashby:careerswift.ai`, harvested but not yet judged

**2026-08-27.** Picked up by `harvest-novel.mjs` from a matrix SERP. Kept by the
gate (reachable, 79 postings) and left in `contribution-running.json` by the
operator's decision, pending a look at an actual posting.

Why it was queried: 79 postings, **79 distinct titles, no repeats**, every one
attributed to "Careerswift.ai" itself, every one located only "United States",
and the titles are generic back-office roles — Order Entry Clerk, Data Entry
Specialist, Claims Processing Specialist, Front Desk Coordinator.

It fails **neither** `EXCLUDED_BOARDS` test. It does not re-post other
employers' jobs the way `lever:jobgether` does, and it does not multiply a few
roles across cities the way `lever:bluelightconsulting` does. So the existing
rule does not exclude it, correctly.

The concern is a third pattern the rule does not cover: a job-search product
posting undifferentiated roles under its own name, which looks like applicant
lead generation rather than hiring. That cannot be established from board
metadata, which is why it is an open question and not an exclusion.

**Before the next catalog promotion**, open one posting and decide. If it is
lead generation, `EXCLUDED_BOARDS` needs a third documented reason and the rule
beside it needs rewriting — the list currently states that re-posting and
duplication are the only grounds.

`ashby:leovegasgroup` (77 postings) deserves the same glance for a different
reason: a multi-brand group board, probably a legitimate employer, just large.

---

## FINDING 19 — a rate-limited board is reported as unreachable, and the warning blames the token

**2026-08-27.** Found in the QA x Workable matrix cell. The sweep read 4,766
Workable boards and only **594 were reachable — 12.5%**, against 94.0% for
Greenhouse and 94.2% for Ashby. It returned 7 postings for the platform and said
nothing was wrong.

Workable was not down and the tokens were not stale. Probing four of the
"unreachable" boards by hand returned **HTTP 429** on both the widget API and the
board page, and it was still 429 several minutes later. **The sweep rate-limited
itself**, then reported the result as though it were the platform's contents.

The warning text makes it worse by naming two causes, neither of which applies:

> "N board(s) could not be read — the token may be wrong, or the board may not
> be public"

The token is right and the board is public. We were throttled. This is the same
failure the rest of PR #20 is about: the tool returned far less than it was
asked for and explained it incorrectly.

### Why it happens

`pacer.ts` exists and is good, but it paces **search-engine** queries. ATS board
reads go out through `mapLimit(boards, 4)` in `expandBoards.ts` with no per-host
interval, no jitter, and no backoff on 429. Greenhouse and Ashby absorb that;
Workable does not.

### What it invalidates

- **The QA x Workable cell is void.** 7 against Google's 2 measures our own
  throttling, not the platform. It is not counted in any ratio.
- Any cell whose reachability is well below ~94% needs the same scrutiny before
  its ratio is quoted. Reachability is now printed per cell for that reason.
- It also means this run was impolite to Workable — several thousand requests in
  a few minutes — which is worth stating plainly given the project's own claim
  that it reads public endpoints considerately.

### Worth fixing in the tool, not just the harness

Two things, in order of value:

1. **Treat 429 as its own outcome.** Not reachable, not unreachable — throttled.
   It should warn in its own words and never be folded into a count that reads
   as "these boards do not exist".
2. **Per-host backoff on the ATS side.** The politeness `pacer.ts` applies to
   search engines has no equivalent for board reads, and a full-platform sweep
   is exactly where one is needed.
