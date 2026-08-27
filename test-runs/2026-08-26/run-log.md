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
