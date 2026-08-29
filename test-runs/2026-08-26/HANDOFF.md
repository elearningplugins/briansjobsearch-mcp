# Handoff — MCP validation run

**Last updated: 2026-08-27.** Supersedes the 2026-08-26 version entirely.
Read this, then `PLAN.md`. `run-log.md` is the append-only record — add to it, never rewrite it.

## Read this part first

The previous session reported Phase 1 finished for two roles. **It was not finished, and the
numbers it produced should not be trusted.** The catalog leg was never run: 152 boards read of
15,524 the catalog offered — 1% coverage. Both role sets are search-engine results, which is
precisely the failure this tool exists to prevent.

It was caught only because the operator named three postings by hand and asked whether the run
had found them. All three were missing. All three were on boards the catalog was holding.

The lesson is in `coverage-check.mjs` now, so it cannot happen quietly again. **Run it before
you report anything.** If it exits non-zero the role is not done, whatever the job count says.

## Step 1 — verify the server is current

Everything in PR #20 is a schema or limit change, and **schemas register at MCP startup**. A
stale server strips every argument below and reinstates every ceiling.

```
npm test                      # expect 771 passing
```

Then over the live MCP:

```
catalog_boards({ sources:["greenhouse"], country:"united states",
                 industry:"computer software", limit:1, include_unclassified:true })
```

**Pass:** the call is accepted and there is **no** warning naming `include_unclassified`.
**Fail:** the warning still tells you to pass the flag → the server is stale. Stop and ask the
operator to restart Claude Code. Do not work around it.

**Ignore the `total`.** An earlier version of this file gave ≈6,975 as the pass mark; it is not
one. Learned boards are merged into the slice, so `total` moves with the state of the learned
store — the same call returned 3,433 on 2026-08-27 with everything working. The absence of the
warning is the check. A number is not.

Also confirm the newer fixes reached the wire — all four are useless until they do:

- `expand_boards` schema has **`boards`** (pass `catalog_boards`' array straight through)
- `expand_boards` and `catalog_boards` accept **`limit: 0`** without erroring
- `catalog_boards({ company: "Wedgewood Pharmacy" })` **finds** `greenhouse:wedgewoodpharmacy`

## Step 2 — the run parameters (decided; do not re-litigate)

- Roles: Software Engineer, QA, Data Analyst, Product Manager
- Scope: **US, anywhere** (remote + onsite + hybrid)
- Window: posted on or after 2026-07-26 (`freshness_hours: 744`)
- **No limits.** Pass `limit: 0`. The goal is every relevant posting, however long it takes;
  caching makes the follow-up cheap. A capped answer is a wrong answer.
- **No country or industry filter on a sweep.** Filtering on either drops every unclassified
  board — the same mistake as the bug this PR opened with. Wedgewood's board is unclassified.
- Chrome validation: 8 hours, **operator pre-authorised, but ask again before starting** —
  it drives their real browser on the debug port.
- On a CAPTCHA: leave the tab open and untouched, pause all Google querying, switch to the
  non-Google work, re-check every ~15 min. Details in PLAN.md Phase 2.

## Step 3 — redo Phase 1 properly, both legs

Per role, and **both** legs are required:

1. **Search leg.** `plan_search`, then run the board-discovery queries yourself with your own
   web search — one per authoritative-timestamp platform, 28 of them. Feed every URL to
   `expand_boards` with `limit: 0`. Stale hits are fine; they are pointers to boards.
2. **Catalog leg — the one that was skipped.** This is what reaches employers search never
   ranked. Either `deep_sweep` with `exhaustive: true` (preferred — it reads the whole
   catalog), or `catalog_boards` paged with `offset` into `expand_boards`. `deep_sweep`
   without `exhaustive: true` reads for **twelve seconds** and stops at 25 jobs.
3. `verify_jobs`, then `render_report`, saved as `mcp/<role>.html` + `mcp/<role>.json`.
4. **`node coverage-check.mjs <role>`.** Green or it is not done.

Harvest `learnedContribution` **incrementally**, after every role and every hourly Chrome
phase, into `catalog/contribution-running.json`. Still do this: the harvest file is what made
FINDING 12 recoverable, and `pruneLearned` is still an LRU, now at 200,000.

## State on disk

| File | What it is |
|---|---|
| `PLAN.md` | The five-phase plan. Authoritative. |
| `run-log.md` | Append-only. Eleven findings so far. |
| `coverage-check.mjs` | The completeness gate. Run it. |
| `harvest.mjs`, `catalog-leg.mjs` | Search-leg and catalog-leg replay scripts |
| `mcp/swe.json`, `mcp/qa.json` | **Incomplete** — search leg only. Regenerate, do not build on. |
| `mcp/urls-*.txt` | The URLs each role's 28 searches returned. Reusable. |
| `catalog/contribution-running.json` | 69 boards learned so far that the shipped catalog lacks |
| `catalog/*-baseline.*`, `*-contaminated-*` | Pre-fix baselines, contaminated. Do not trust. |

Verify the learned store before starting:

```
node -e "const {readLearned}=require('./dist/src/core/learnedBoards.js'); console.log(readLearned().length)"
```

**Expect a double-digit number.** It was 66 boards / 10KB on 2026-08-27, and it agrees exactly
with `catalog/contribution-running.json`. The store now holds only boards the shipped export
does **not** have, so it grows at the pace of discovery — a few per sweep, not thousands.

**A large number now means the fix is not loaded, not that the store is dirty.** If it is in the
thousands, the MCP server or your `dist` predates FINDING 12: rebuild, restart, and re-check
before running anything, because a sweep on a stale build refills the store within minutes.

> **Do not wipe the store.** An earlier version of this file said to. Doing so now destroys the
> only copy of the run's novel boards. If it does need cleaning, filter it — keep what the
> shipped catalog lacks — and reconcile against the harvest file. Back it up first either way.

## Traps that have already caught someone

1. **Verifying a fix is not doing the work.** The catalog leg was skipped because the bug
   blocking it was found, fixed, and proven on five boards — and that felt like completion.
   Five boards of 15,524 proves the plumbing and collects nothing.
2. **Copying your own previous role, not the plan.** The QA role inherited the missing catalog
   leg from the SWE role. Re-read `PLAN.md` at the start of each role.
3. **A short answer looks exactly like a complete one.** `expand_boards` now warns on
   truncation — read the warnings, every call.
4. **Only 30 of 54 sources expose an authoritative timestamp.** iCIMS, Dayforce, Avature,
   Gusto, TriNet, CATS, Keka, Gem, Dover and the `*-ats` catch-alls do not. Report those as
   `age: unverified`. Never assert an age from a `qdr:` filter — that is a crawl date.
5. **Never infer a salary.** Verbatim or null.

## Open findings, not yet fixed

- **`jobs.workable.com/view/<id>` identifies no board** and warns about nothing. Search returns
  that form routinely, so the loss is not marginal.
- **Role widening crosses disciplines.** Ten QA titles returned "Staff Backend Software
  Engineer". `widen_roles: false` exists in the core, is not on the MCP schema.
- **City-permutation duplicates defeat dedupe.** Same title, same company, same body, different
  city. Excluding named boards treats the symptom one company at a time.
- ~~**`deep_sweep`'s 12s default**~~ — checked 2026-08-28 and this was never true of
  `deep_sweep`, which defaults `exhaustive: true` in its own handler. The 12s clock applies to
  `find_jobs`' catalog leg, where it is deliberate: that tool answers under a request deadline.
  The real defect was the warning, which told a truncated caller to raise `budget_ms` or narrow
  the slice and never named the flag that actually lifts the clock. Fixed.

Fixed since this file was written, so **not** open any more: FINDING 12, the learned store
filling with boards the catalog already held and evicting the ones it did not. See the run log.

## Definition of done

`RESULTS.md` plus a published Artifact, carrying:

- the four reconciliation buckets (Both / MCP-only / Google-only / out-of-window)
- a **cause** for every Google-only row, not just a count
- the hand-validation error rate from the ~80 postings opened in Chrome
- `catalog/contribution.json` and a PR regenerating `data/catalog/boards-v1.json.gz`
- before/after Google-only counts proving the new boards mattered
- **`coverage-check.mjs` green for all four roles**

Success is two numbers moving: Google-only **down**, catalog boards **up**. A large MCP-only
bucket is a success signal — search cannot rank a job posted today.
