# Handoff — MCP validation run, 2026-08-26

You are picking up a paused validation run of the Brian's Job Search MCP.
Read this, then `PLAN.md` in the same directory. `run-log.md` is the append-only
record of what has actually happened.

## Where the run stopped and why

Phase 0 is **complete**. Phase 1 had barely started (throwaway catalog paging only,
no jobs collected) when it was paused to land two fixes.

**The run is blocked on one thing: the MCP server must be restarted.** The fix in
this PR changes the `catalog_boards` input schema, and the server process loads its
schema at startup. Until it restarts, `include_unclassified` is stripped on the way
in and the run would measure the old, narrower behaviour.

Nobody can restart it from inside a Claude Code session — the MCP server is a child
of the CLI process. The human operator restarts Claude Code. Your **first action**
is to verify the restart took (step 1 below). Do not skip it: every number this run
produces is wrong if you are talking to a stale server.

## Run parameters (already decided — do not re-litigate)

- Roles: Software Engineer, QA, Data Analyst, Product Manager
- Scope: **US, anywhere** (remote + onsite + hybrid)
- Window: posted on or after **2026-07-26** (`freshness_hours: 744`)
- Chrome validation: **8 hours, pre-authorised by the operator**, driving their real
  Chrome on the debug port
- On a CAPTCHA: **leave the tab open and untouched.** Do not reload, navigate away,
  or open a second tab. The operator checks in periodically and will solve it.
  Pause all Google querying, switch to the non-Google work, re-check that one tab
  every ~15 min. See PLAN.md Phase 2.

## Step 1 — verify the restart before anything else

```
npm test                     # expect 763 passing
```

Then over the live MCP, confirm the schema fix is actually in the running server:

```
catalog_boards({ sources:["greenhouse"], country:"united states",
                 industry:"computer software", limit:1,
                 include_unclassified:true })
```

**Pass:** `total` is ~6,975 for the four-platform slice (or 44,066 across all
platforms) and the response carries **no** warning mentioning `include_unclassified`.

**Fail:** `total` is ~1,631 and the warning still tells you to pass the flag. That
means the server is stale. Stop and tell the operator to restart. Do not work around
it.

## Step 2 — resume Phase 1

Follow `PLAN.md`. The scoping decision already made, and worth keeping: `plan_search`
emits 357 queries per role (204 precise + 153 board-discovery), which is 1,428 across
four roles and not runnable. The agreed scope is **one board-discovery query per
platform that exposes an authoritative timestamp — 28 platforms × 4 roles = 112
searches**, run with your own `WebSearch` tool, not Chrome. Chrome is the validation
instrument (Phases 2–3), never the search engine for Phase 1.

Re-run `plan_search` yourself rather than reusing `mcp/plan-software-engineer.json` —
it was generated against the pre-fix server.

## State on disk

| File | What it is |
|---|---|
| `PLAN.md` | The full five-phase plan. Authoritative. |
| `run-log.md` | Append-only. Add to it; do not rewrite history. |
| `catalog/learned-baseline.jsonl` | Learned store as captured — **contaminated, do not trust** |
| `catalog/contribution-baseline.json` | 79 rows, also contaminated |
| `catalog/learned-contaminated-preserved.jsonl` | The wiped store, kept for forensics |
| `mcp/plan-software-engineer.json` | Pre-fix plan output. Regenerate. |

**The learned-boards store was deliberately wiped to empty** before Phase 1, so that
anything in it at the end is provably a discovery of this run. Verify it is still
clean before you start:

```
node -e "const {readLearned}=require('./dist/src/core/learnedBoards.js'); console.log(readLearned().length)"
```

Expect `0`, or only boards this run has since learned. If it holds ~20,000 rows again,
something re-ran the old test suite from a stale build — rebuild and re-wipe.

## Two traps that already caught one agent

1. **`pruneLearned` is LRU on `last_seen`, capped at 20,000.** A later catalog sweep
   can evict boards learned earlier in the same run. **Harvest
   `learnedContribution` incrementally** — after every role and every hourly Chrome
   phase — into `catalog/contribution-running.json`. Harvesting once at the end
   loses data silently.

2. **Only 30 of 54 sources expose an authoritative timestamp.** iCIMS, Dayforce,
   Avature, Gusto, TriNet, CATS, Keka, Gem, Dover and the `*-ats` catch-alls do not.
   Their postings can never reach `freshness_confidence: "high"`, so they are
   structurally un-ageable. Report them as `age: unverified`. Never assert a posting
   age from a `qdr:` filter — that is a crawl date, not a posting date.

## Definition of done

`RESULTS.md` plus a published Artifact, carrying:

- the four reconciliation buckets (Both / MCP-only / Google-only / out-of-window)
- a **cause** for every Google-only row, not just a count
- the hand-validation error rate from the ~80 postings opened in Chrome
- `catalog/contribution.json` and a PR regenerating `data/catalog/boards-v1.json.gz`
- before/after Google-only counts proving the new boards mattered

Success is **two** numbers moving: Google-only **down**, catalog boards **up**.
A large MCP-only bucket is a success signal — search cannot rank a job posted today.
