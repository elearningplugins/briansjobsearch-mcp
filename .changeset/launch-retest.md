---
"briansjobsearch-mcp": patch
---

`verify_jobs` reads a Workable job from its own record, so a hybrid job is no longer reported as remote and a remote job keeps its location. Links to an employer's Workable board now verify with the job's title, employer, place, date and pay. Hybrid Breezy jobs are reported as hybrid.

Breezy jobs are dated from their own pages. The board feed gives the date an employer last republished a job, which could make a job first posted months or years ago look new.

A search with a location asks the SmartRecruiters and Workable indexes for jobs there first. "Product Manager" no longer matches "Product Marketing Manager" or "Engineering Manager, Product", and "Data Analyst" widens to business intelligence titles instead of machine learning ones.

The command line refuses a blank list such as `--sources=`, a one-dash flag such as `-sources`, a repeated flag, and an unquoted `--roles Software Engineer`, instead of running a wider search. Search warnings no longer recommend an option the caller does not have, and a report requested while a sweep is checking pay says so.

Adds 13 boards to the catalog, including the Veolia board now in use, which lists more than 2,000 openings.
