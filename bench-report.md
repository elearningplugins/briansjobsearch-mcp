# Discovery strategy benchmark

Generated 2026-08-23T23:55:21.003Z

Ages come from authoritative ATS timestamps (Greenhouse `first_published`,
Lever `createdAt`, Ashby `publishedAt`), not from any search engine's idea of
recency. `fresh` is the only column that matters: it is the share of results a
job seeker would actually consider new.

| Strategy | found | live | dead | undated | **fresh <24h** | <7d | median age | oldest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A: broad title + recency words | 8 | 5 | 3 (38%) | 0 | **0 (0%)** | 2 (40%) | 12.1d | 1664.0d |
| B: narrow senior title | 8 | 4 | 4 (50%) | 0 | **0 (0%)** | 0 (0%) | 41.0d | 319.9d |
| C: plain BJS query (greenhouse) | 8 | 4 | 4 (50%) | 0 | **0 (0%)** | 1 (25%) | 21.4d | 30.3d |
| D: plain BJS query (lever) | 5 | 1 | 4 (80%) | 0 | **0 (0%)** | 1 (100%) | 6.3d | 6.3d |

## Notes

- **A: broad title + recency words** — site:job-boards.greenhouse.io "Software Engineer" posted today new opening — recency terms added to the query text
- **B: narrow senior title** — "Staff Product Manager" site:jobs.ashbyhq.com — narrow, low-competition query
- **C: plain BJS query (greenhouse)** — "Software Engineer" site:greenhouse.io remote United States — the exact BJS query, no recency filter available
- **D: plain BJS query (lever)** — "Software Engineer" site:lever.co remote United States -jobgether

**No strategy surfaced anything under 24 hours.** That is the signature of a relevance-ranked search: an old posting has had longer to accumulate the links and engagement that ranking rewards, so age is anti-correlated with rank. No amount of query rewriting fixes that — only a real recency filter does.
