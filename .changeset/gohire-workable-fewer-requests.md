---
"briansjobsearch-mcp": patch
---

Sweeps send far fewer requests to Workable and GoHire, the two platforms that rate-limited a tester's sweep. Workable's cross-company search is now asked only for postings inside the sweep's own date window (its last day, week or month), where it used to page through every posting it ranked by relevance; a 24-hour search for "qa manager" drops from 242 results to 5. A full sweep now downloads GoHire's one list of every job it hosts and skips GoHire boards whose company lists no job with a matching title, and says how many it skipped; a board is placed by its full address or, failing that, by its company name when no other board shares it, and a board the list cannot place is still read. GoHire boards stored under their full address are read in one request instead of two, and the weekly board refresh learns that address for the others from GitHub's servers, a batch at a time. The 130 GoHire boards listed under both their code and their full address are now listed once (200,190 to 200,050 boards).

`bjs sweep` without `--all` now reads for 60 seconds instead of 12, since a terminal has no host deadline, and also checks GoHire's job list. `find_jobs` keeps its 12-second sample.
