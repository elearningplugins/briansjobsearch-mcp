# Validation report

Generated 2026-08-23T21:26:27.714Z · provider `chrome:google`

Ground truth is the union of results behind every per-ATS search link
briansjobsearch.com generates for the same query. See METHODOLOGY.md.

## Summary

| Query | Shape | BJS jobs | MCP jobs | Recall | Dead links | Freshness (high conf.) |
| --- | --- | --- | --- | --- | --- | --- |
| common-role-remote-us | common | 21 | 0 | 0.0% | n/a | n/a |

## Acceptance bar

| Metric | Bar | Actual | Result |
| --- | --- | --- | --- |
| Recall on common roles | >= 70.0% | 0.0% | FAIL |
| Dead-link rate | <= 5.0% | n/a | no data |
| Freshness accuracy (high confidence) | >= 90.0% | n/a | no data |

## The plan_search + verify_jobs path

Here the host AI runs the searches, so discovery recall is BJS's own by
construction — the table below confirms the generated plan is query-for-query
identical to the oracle's. What is measured is the half this server performs:
verifying BJS's raw results.

| Query | Plan == oracle | BJS jobs | Verified | Already dead | Stale | Undated | High conf. |
| --- | --- | --- | --- | --- | --- | --- | --- |
| common-role-remote-us | yes | 21 | 1 | 5 | 9 | 1 | 0 |

Across every query, **5 of 21** postings that BJS surfaced (23.8%) were already dead when checked. That is the value this path adds over handing a user raw search results.

Of the 1 verified postings, 0 (0.0%) carry an authoritative ATS timestamp.

## Per-query detail

### common-role-remote-us

- BJS oracle: 21 jobs from 0 searches (0 blocked or empty)
- MCP returned: 0; matched 0 of the oracle set
- High-confidence timestamps: 0

**Missed by the MCP** (fix the query pattern or source coverage for these):

- `greenhouse` Senior Software Engineer - Remote US — https://boards.greenhouse.io/seamlessai/jobs/4949208004
- `greenhouse` Senior Software Engineer, Takeoff — https://job-boards.greenhouse.io/pilothq/jobs/8729126002
- `greenhouse` Senior Software Engineer II - Remote - US — https://boards.greenhouse.io/samsara/jobs/8063736
- `greenhouse` Software Engineer - US Remote — https://job-boards.greenhouse.io/perfectserve/jobs/6009029004
- `greenhouse` Principal Software Engineer (Remote) — https://job-boards.greenhouse.io/8thlightrebuild/jobs/7748811003
- `greenhouse` Staff Software Engineer — https://job-boards.greenhouse.io/codepath/jobs/5212924007
- `greenhouse` Full Stack Software Engineer (Remote) — https://job-boards.greenhouse.io/unframe/jobs/4943017101
- `greenhouse` (untitled) — https://job-boards.greenhouse.io/greenplaces/jobs/4461030008
- `greenhouse` (untitled) — https://job-boards.greenhouse.io/planetscale/jobs/4064138009
- `greenhouse` (untitled) — https://boards.greenhouse.io/dagsterlabs/jobs/6309102003

**Run warnings:**

- find_jobs was skipped (--plan-only).

