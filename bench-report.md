# Discovery strategy benchmark

Generated 2026-08-24T00:00:35.073Z

Ages come from authoritative ATS timestamps (Greenhouse `first_published`,
Lever `createdAt`, Ashby `publishedAt`), not from any search engine's idea of
recency. `fresh` is the only column that matters: it is the share of results a
job seeker would actually consider new.

| Strategy | found | live | dead | undated | **fresh <24h** | <7d | median age | oldest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E: explicit "posted in the past 24 hours" | 4 | 4 | 0 (0%) | 0 | **0 (0%)** | 0 (0%) | 1143.4d | 1664.0d |
| F: control, no recency phrase | 5 | 3 | 2 (40%) | 0 | **0 (0%)** | 0 (0%) | 23.4d | 219.2d |

## Notes

- **E: explicit "posted in the past 24 hours"** — "Software Engineer" site:job-boards.greenhouse.io "posted in the past 24 hours" (all greenhouse results, untrimmed)
- **F: control, no recency phrase** — "Software Engineer" site:job-boards.greenhouse.io (all greenhouse results, untrimmed)

**No strategy surfaced anything under 24 hours.** That is the signature of a relevance-ranked search: an old posting has had longer to accumulate the links and engagement that ranking rewards, so age is anti-correlated with rank. No amount of query rewriting fixes that — only a real recency filter does.
