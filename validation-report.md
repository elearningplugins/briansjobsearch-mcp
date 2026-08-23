# Validation report

Generated 2026-08-23T03:36:27.605Z · provider `brave+duckduckgo`

Ground truth is the union of results behind every per-ATS search link
briansjobsearch.com generates for the same query. See METHODOLOGY.md.

## Summary

| Query | Shape | BJS jobs | MCP jobs | Recall | Dead links | Freshness (high conf.) |
| --- | --- | --- | --- | --- | --- | --- |
| common-role-remote-us | common | 0 | 0 | n/a | n/a | n/a |

## Acceptance bar

| Metric | Bar | Actual | Result |
| --- | --- | --- | --- |
| Recall on common roles | >= 70.0% | n/a | no data |
| Dead-link rate | <= 5.0% | n/a | no data |
| Freshness accuracy (high confidence) | >= 90.0% | n/a | no data |

## Per-query detail

### common-role-remote-us

- BJS oracle: 0 jobs from 3 searches (2 blocked or empty)
- MCP returned: 0; matched 0 of the oracle set
- High-confidence timestamps: 0

**Run warnings:**

- The brave+duckduckgo search provider rate-limited or challenged 3 of 3 queries; coverage for this run is incomplete.
- Sources with no usable results this run: ashby, greenhouse, lever.
- No postings matched this search.

