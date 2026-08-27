# MCP Validation Run — 2026-08-26

Build under test: `b716f26` (merge of PR #19, `feat/find-jobs-vendor-first`), rebuilt clean from `main`.
Scope: **US, anywhere** (remote + onsite + hybrid). Window: **posted on or after 2026-07-26** (one month).
Roles: Software Engineer, QA, Data Analyst, Product Manager.

## Ground rules (from the MCP's own contract)
- A posting's age is only asserted when `posted_at` carries `freshness_confidence: "high"`. Google `qdr:` is a *crawl* filter, never a posting date. Anything else is recorded as `age: unverified`.
- `salary` is copied verbatim or left null. Never inferred.
- The catalog is partial. Its slice size is never reported as "the number of jobs that exist."
- Chrome is the *validation instrument*, not a second scraper. It confirms whether a posting the MCP claimed is real and in-window, and surfaces postings the MCP never saw.
- **Every Google-only board is a catalog contribution, not just a defect.** A miss that traces to "we never knew that board existed" is fixed by learning the board, and the run is set up so that happens automatically (Phase 5).

---

## Phase 0 — Freeze the build (done, pending your restart)
1. `main` fast-forwarded `37eee86 -> b716f26`, `npm ci`, `npm run build`. ✅
2. **You restart Claude Code.** The stdio MCP server is spawned at session start, so the running process is still the pre-rebuild one.
3. First call after restart: `list_sources` + a trivial `plan_search`. Record the tool inventory and any version string into `run-log.md`. If the inventory does not include the PR #19 additions (`vendor_search`, `catalog_boards`, `deep_sweep`, `sweep_results`, `scan_site`, `expand_career_page`), the restart did not take and we stop.
4. `npm test` on the MCP repo — a red suite before we start means the run measures the wrong thing.

## Phase 1 — MCP search pass (~60–90 min, no Chrome)
Per role, in order (SWE, QA, Data Analyst, PM):
1. `plan_search` with the role + US + 1-month window. Save the emitted query plan verbatim — this is what Phase 3 replays in Chrome.
2. Run the planned web searches myself, collect every URL including stale-looking ones.
3. `catalog_boards` filtered to US, paging with `offset` until exhausted or a hard cap of 5 pages; keep the token list.
4. `expand_boards` over **every** URL from step 2 **plus** the catalog tokens from step 3. This is the step that finds today's postings.
5. `verify_jobs` on the union.
6. `render_report`, saved as `mcp/<role>.html` + the raw JSON as `mcp/<role>.json`.

Output of Phase 1: four normalized CSVs, one row per posting — `employer, title, url, platform, posted_at, freshness_confidence, location, salary`. This is the **MCP set**.

Between roles: a 10-minute pause. Rate limits are the constraint here, not wall-clock.

## Phase 2 — Build the Google reference set (starts the 8h window)
This is the "what should we have found" side. It is deliberately independent of Phase 1 so the comparison means something.

For each role, a fixed grid of site-scoped queries against the ATS platforms, run in your real Chrome on the debug port:
`site:boards.greenhouse.io`, `site:jobs.lever.co`, `site:jobs.ashbyhq.com`, `site:myworkdayjobs.com`, `site:apply.workable.com`, `site:jobs.smartrecruiters.com`, `site:recruiting.paylocity.com`, `site:job-boards.greenhouse.io`
× 4 roles × `qdr:m` = 32 query cells.

Per cell: open the query, scroll to the end of results, page through up to 5 SERPs, capture every job URL. Then **close the tab and idle 4–6 minutes** before the next cell. That pacing is the whole reason this takes 8 hours — it keeps the session from tripping a bot interstitial, which would silently truncate the reference set and make the MCP look better than it is.

Budget: 32 cells × ~8 min working + ~7 min idle ≈ **8 hours**, run as 8 hourly phases of ~4 cells each.

Per hourly phase I write `chrome/phase-N.json` and a one-paragraph status to the run log, so an interruption at hour 5 still leaves five usable hours of data. The log always states which cells ran, which are `pending-captcha`, and which never ran — so when you check in you can see the state of the run in one screen.

**On a CAPTCHA / "unusual traffic" interstitial** — I leave the tab open, untouched,
exactly as it is, so you can solve it whenever you next look. I do not reload it,
navigate it away, or open a fresh tab to route around it; a second tab hammering
the same session is how a soft interstitial turns into a hard block. Specifically:

- the blocked cell is marked `pending-captcha` in the run log with its query, and
  goes back in the queue rather than being dropped
- **all** Google querying pauses, not just that cell — the interstitial is on the
  session, so the next cell would hit it too
- the hour is not wasted: I switch that time to the work that never touches
  Google — Phase 3 hand-validation of MCP postings (those open ATS pages
  directly) and the Phase 5 `expand_boards` replay of misses already collected
- every ~15 min I check that one tab for whether it has cleared. One check, no
  interaction. If it has, Google cells resume where they left off
- if it is still blocked when the 8h window closes, the remaining cells are
  reported as **not run** rather than as **zero results**. A truncated reference
  set silently flatters the MCP, and that is the one failure mode this whole run
  exists to avoid

**Hard stops** (I stop and tell you):
- Chrome debug port unreachable → stop entirely
- you're actively driving the browser mid-phase → I pause; this is your real profile

## Phase 3 — Validate the MCP set in Chrome (interleaved with Phase 2)
Inside each hourly phase, after the search cells, I spend ~10 minutes opening a **sample of 10 MCP-found postings** directly (highest-freshness first, then a random tail) and record for each:
- does the URL still resolve to a live posting? (dead/redirected = MCP false positive)
- does the page state a posting date, and does it match `posted_at`?
- is the title/employer/location what the MCP reported?

Across 8 phases that is ~80 postings validated by hand — enough to put an error bar on the MCP set rather than just asserting it is correct.

## Phase 4 — Reconcile (~45 min, after the window)
Join the MCP set and the Google reference set on normalized URL, then on `(employer, title)` for near-misses. Four buckets:

| Bucket | Meaning | What it tells us |
|---|---|---|
| **Both** | MCP found it, Google found it | baseline agreement |
| **MCP only** | Google never surfaced it | the tool working as designed — fresh postings search engines have not ranked yet |
| **Google only** | MCP missed it | **the finding that matters.** Triaged below. |
| **Neither in-window** | in the set but `posted_at` older than 2026-07-26 | freshness-filter leakage |

Every **Google only** row gets a cause assigned, not just a count:
- board token absent from `catalog_boards` → catalog gap
- token present but `expand_boards` returned nothing → expansion bug
- returned but filtered out by role synonyms → `roleSynonyms.ts` gap
- returned but dropped by the date filter → freshness bug
- platform not supported at all → coverage gap

Causes 1 and 5 are **catalog work**, and Phase 5 acts on them in this same run. Causes 2–4 are **code bugs**, and become issues.


## Phase 5 — Feed the misses back into the catalog (~60 min, after the window)

This is the part that makes the run pay for itself. The MCP already has the whole
mechanism — `recordLearnedBoards` remembers every board a run *reaches*, and
`learnedContribution` / `mergeContributions` / `catalog:export --merge` promote
those into the shipped `boards-v1.json.gz`. Nothing new gets built; the run just
has to walk the Google-only URLs through it.

1. **Snapshot the baseline first.** Record `catalogMeta()` (row count + version)
   and copy the current learned file aside, so the run's contribution is
   measurable rather than asserted. Confirm `learnedEnabled()` is true — if
   `BJS_LEARNED_BOARDS=off` is set in the environment, the whole phase is a no-op
   and I'd rather find that out now than at the end.

2. **Replay every Google-only URL through the expander.** For each miss:
   - a recognized ATS host → `expand_boards` on the URL. If the board comes back
     with postings, the cause was **catalog gap** and the board is now learned.
     If it comes back empty, the cause was an **expansion bug** — that is a code
     issue, and the board is *not* a contribution.
   - an unrecognized host → `expand_career_page`, falling back to `scan_site`, to
     find the real ATS behind the company's careers page. Companies that proxy
     their board behind their own domain are exactly the ones a `site:` search
     grid finds and the catalog does not.

3. **Harvest.** `learnedContribution(readLearned(), shippedCatalog())` → the
   boards the shipped catalog does not hold, written to
   `catalog/contribution.json`. `contributionReport(...)` → the human-readable
   version for the PR body.

4. **Verify before promoting.** Each candidate board gets one live fetch to prove
   the token actually addresses a real board. A token that 404s does not go in —
   a hint index that points at nothing is worse than a smaller one that doesn't.

5. **Re-export and prove it moved the needle.**
   `npm run catalog:export -- --merge catalog/contribution.json`, then
   `npm test` and `npm run test:catalog`. Then the real check: **re-run Phase 1
   for all four roles against the new catalog** and confirm the Google-only
   bucket actually shrank. A catalog that grew but found nothing new is not a win.

6. **Ship it.** Branch, commit the regenerated `data/catalog/boards-v1.json.gz`,
   PR with `contributionReport` output as the body and the before/after
   Google-only counts as the evidence. Per your standing preference I'll run the
   `pr-quality` skill on it.

**A privacy note I'm going to hold to:** the learned-boards file on disk is a
record of what you searched for. The *contribution* deliberately carries only
`source`, `token`, `name` — boards, never postings, never queries — which is
what makes it safe to put in a public PR. I'll diff `contribution.json` against
that rule before anything is pushed, and contributed rows keep `industry` and
`country` empty rather than guessing, so they can't match filters they have no
business matching.

## Deliverables
- `run-log.md` — append-only, timestamped, written as we go
- `mcp/*.json`, `chrome/phase-*.json` — raw evidence
- `RESULTS.md` + a published Artifact — the four buckets, the miss-cause table, the hand-validation error rate, and a ranked list of what to fix in the MCP
- `catalog/contribution.json` + a PR regenerating `data/catalog/boards-v1.json.gz` — the boards this run taught the catalog, with before/after Google-only counts as proof they mattered

## What this run does *not* claim
It does not measure recall against "all jobs that exist." Google is a biased reference set that under-represents exactly what this tool is built to find. A large **MCP only** bucket is a success signal, not noise — the number to drive down is **Google only**.

Nor does it treat the catalog as fixed. The catalog ships partial *by design*, and
a run that surfaces boards it doesn't know is the intended way it grows — so the
success measure for this run is two numbers, not one: **Google-only down** and
**catalog boards up**.
