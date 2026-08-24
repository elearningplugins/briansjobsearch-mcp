# Discovery strategy benchmark

Generated 2026-08-24T00:09:55.281Z

Ages come from authoritative ATS timestamps (Greenhouse `first_published`,
Lever `createdAt`, Ashby `publishedAt`), not from any search engine's idea of
recency. `fresh` is the only column that matters: it is the share of results a
job seeker would actually consider new.

| Strategy | found | live | dead | undated | **fresh <24h** | <7d | median age | oldest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| I: allowed_domains param | 10 | 7 | 3 (30%) | 0 | **0 (0%)** | 2 (29%) | 23.4d | 142.3d |
| J: pooled fan-out (backend engineer) | 7 | 2 | 3 (43%) | 0 | **0 (0%)** | 0 (0%) | 118.4d | 118.4d |

## Notes

- **I: allowed_domains param** — query "Software Engineer" hiring now + allowed_domains=[job-boards.greenhouse.io] — enforced parameter, no site: in query text
- **J: pooled fan-out (backend engineer)** — "Backend Engineer" site:job-boards.greenhouse.io remote — a second role, testing whether volume surfaces fresh items

**No strategy surfaced anything under 24 hours.** That is the signature of a relevance-ranked search: an old posting has had longer to accumulate the links and engagement that ranking rewards, so age is anti-correlated with rank. No amount of query rewriting fixes that — only a real recency filter does.
