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


---

## Which order of operations finds jobs fastest (2026-08-26)

`npm run bench:order` draws a random role, a random pair of platforms and
sometimes an industry, then runs every strategy against that same draw under
the same budget. Ten trials, twenty seconds each, seeded so a run repeats
exactly. Every strategy meets each trial with a cold board cache, or whichever
ran first would look slow and the rest would look instant.

| strategy | found | median 1st job | found anything | boards read |
| --- | ---: | ---: | ---: | ---: |
| catalog sweep, catalog order | 126 | 4.0s | 90% | 775 |
| vendor index, then catalog | 135 | 2.4s | 100% | 850 |
| **vendor index, then known-first catalog** | **178** | **2.2s** | **100%** | 800 |
| vendor index only | 41 | 2.2s | 100% | 0 |
| catalog sweep, known boards first | 136 | 4.5s | 100% | 575 |
| industry slice, then unfiltered | 60 | 3.9s | 90% | 500 |

Medians across trials. "Found anything" is the share of trials that returned at
least one job, which matters more than the count: a strategy that finds nothing
one time in five is not a strategy.

**The winner is what `deep_sweep` already does**, with the family ordering
`catalogSweep` already applies — so this validated the default rather than
changing it. The two parts each earn their place:

- *The cross-company index first.* SmartRecruiters and Workable answer for
  every company on them in one request, which is why the first job arrives in
  2.2 seconds rather than 4, and why every trial found something. Alone it is
  weak (41), because it is two platforms out of twenty-eight.
- *Then the catalog, known boards first.* Comparing the two rows that differ
  only in that ordering: 135 → 178 jobs and 2.4s → 2.2s.

**Do not** split the budget between a narrow slice and a broad one. "Industry
slice, then unfiltered" was the weakest of the catalog strategies and the
slowest to a first result: half a budget rarely reaches anything, twice.

### What the simulation found that reading the code did not

Two trials swept **zero** boards from platforms holding 2,698. A third of the
catalog records no industry — every board imported from a published board list
rather than the company dataset — so `industry: "internet"` meant "internet
*and we happen to know it*", which for Teamtailor, Recruitee and Workable is
none of them. Unknown is now treated as unknown rather than as different, and
the baseline strategy went from 29 jobs to 126 on the strength of that alone.

> **The numbers above were measured with a benchmark that wrote to the memory it
> was measuring.** Every strategy ran against the same draw back to back, and
> only the *reads* were suppressed for the cold strategies — so "catalog order"
> recorded the boards it matched, and "known boards first", running third and
> fifth in the same trial, read them back as boards it already knew. The
> comparison that bug inflates (135 → 178 jobs, 2.4s → 2.2s) is the one this
> table exists to make, so treat that row as an upper bound rather than a
> measurement. `bench:order` no longer writes at all, and reads the memory once
> per family and holds it; a rerun is needed before these numbers can be
> compared with anything measured after that fix.

A caveat on reading the two runs against each other: the second had both warm
memory *and* that fix, so the cold-to-warm difference is not a measure of the
memory. Only the within-run pairs above are.
