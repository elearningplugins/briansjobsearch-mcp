---
name: ats-payload-survey
description: Surveys ATS job-board payloads at scale using the public Jobs-Dataset HuggingFace bucket, to decide which platforms a job-search tool should support and which fields it should read. Use when adding ATS coverage, auditing whether an existing integration reads everything a platform publishes, deciding whether a platform states posting dates or salary, or re-running the survey after the dataset refreshes.
---

# ATS Payload Survey

## Overview

Job-search tooling lives or dies on three facts per ATS platform: does it publish
a **posting date**, does it publish **salary**, and does it say whether a job is
**remote**. Guessing those wrong is expensive in both directions — a platform
wrongly dismissed costs thousands of companies, and a field wrongly assumed
absent means shipping "not stated" over data that was there all along.

The public [Jobs-Dataset bucket](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket)
answers the first question well and the rest badly. Its `data/full` parts carry
an `entire_json` column holding **the raw ATS response for each posting**, which
is the only reliable way to see what a platform actually returns.

Two rules govern everything below:

1. **The dataset is a map of where to look, never a witness to what a platform
   publishes.** It records its own crawler's reach. Verify every conclusion
   against a live board before writing code.
2. **Never write a parser for a payload shape you have not seen.** Field names
   are not guessable. Each wrong guess in the source session cost a platform.

## When to Use

- Adding support for a new ATS platform, or deciding which to add next.
- Auditing an existing integration: is it reading every field the platform states?
- Answering "does this platform publish dates / salary / a remote flag?"
- Re-running the survey after the bucket refreshes.

## The dataset

```
data/companies/companies.parquet   16 MB    109,314 companies, ATS-labelled, with board tokens
data/minimal/part-{0..12}.parquet  ~20 MB   5.2M postings, no raw payloads
data/full/part-{0..12}.parquet     ~1.2 GB  the same postings WITH entire_json
```

`data/full` is roughly **16 GB in total**. Check free disk before starting and
process **one part at a time, deleting each before the next**. Parts are sharded
by platform, not evenly: one part may be 400,000 Workday postings and nothing
else, while another holds six platforms.

`companies.parquet` is the useful half for discovery — its `slug` column is the
**board token**, which is what a board-expansion API needs.

## Procedure

### 1. Set up

```bash
python3 -m venv /tmp/pqenv && /tmp/pqenv/bin/pip install -q pyarrow
```

### 2. Survey one part at a time

`scripts/survey-part.sh N` downloads part N, inventories every ATS's date, pay
and remote fields with fill rates, and deletes the 1.2 GB file. Run parts
sequentially, never in parallel — they share a filename and the disk budget.

Read `entire_json` **one row group at a time**. A part holds 6–14 row groups;
loading all 400,000 raw payloads at once is unnecessary and slow.

### 3. Rank candidates by what they publish

A platform is worth supporting when it states a **date**. Salary and remote
flags are valuable but secondary — a posting that cannot be dated cannot answer
"what is new", which is usually the whole question.

### 4. Verify every finding against a live board

This is the step that matters, and it is one request:

```bash
curl -s "https://<board-api>/<token>/jobs" | head -c 2000
```

Check the actual field names and whether they are populated. Expect the dataset
to be wrong in both directions.

### 5. Only then write the parser

Copy the field names from the payload you just read. Where a platform states an
answer — remote, salary, date — use it, and never override it with something
inferred from free text.

## What this survey found, and what it cost to assume

Full results in `references/findings.md`, endpoints in
`references/verified-endpoints.md`, and the triage of a market-share list in
`references/platform-triage.md`. The shape of the errors matters more
than the specifics:

| The dataset said                         | The platform actually does                                 |
| ---------------------------------------- | ---------------------------------------------------------- |
| JazzHR: **0%** of 145,000 postings dated | states `datePosted` on every posting page                  |
| GoHire: **13%** dated                    | states it on every posting page checked                    |
| JobScore: no usable date field           | three date fields; it is `opened_date`, not `posted_at`    |
| Greenhouse: `first_published` on **56%** | **100%** across 1,246 live postings                        |
| Paycom: **100%** dated                   | 14% share one date — a backfill artifact; pages carry none |
| ApplicantPro: `posted_date` on 67%       | the feed calls it `startDateRef`, and states it on all     |

Four platforms were nearly rejected on a summary. Reading one payload reversed
the answer each time, at a cost of one HTTP request.

The mirror-image error is just as common. In the same audit, on platforms
**already supported**:

- ADP stated `payGradeRange` on 38% of 359,000 postings, **in the response
  already being parsed**, and it was never read.
- UltiPro stated `PayRange` on 55% of 165,000 postings; salary was never fetched.
- Paylocity stated `IsRemote`; remoteness was being inferred by searching the
  location text for the word "remote", which marked six genuinely-remote jobs as
  onsite because their location read "CDC-Chamblee".
- Oracle stated `WorkplaceType`; no remote flag was set at all.
- Workday's list endpoint dates postings only as "Posted 30+ Days Ago", which
  resolved to null; its detail endpoint states an exact `startDate`.

So audit supported platforms as carefully as unsupported ones. **The commonest
defect is not a missing integration — it is an integration that ignores a field
the platform is already sending.**

## Correcting the dataset against a market-share list

The dataset only knows the platforms its crawler met. It has no label at all for
Teamtailor or Recruitee, both of which publish clean keyless feeds and one of
which claims over 12,000 customers. So check a tech-detection list (BuiltWith
and similar) against the labels before concluding a platform is missing.

That list needs triage of its own, because it detects **installed technology,
not job boards** — its largest entries include a workflow automation tool, a
chat widget and a grants system, none of which ever hold a posting. See
`references/platform-triage.md`.

## Traps

- **List versus detail payloads.** Workday, UltiPro, Oracle and BambooHR state far more in
  their per-posting detail endpoint than in the board listing. If the dataset
  shows a field the list response lacks, it was captured from detail. Fetch
  detail only for postings that survive filtering — one request each, on a few,
  rather than on the whole board. BambooHR is the clearest case: its list
  endpoint `/<token>/careers/list` names every job and dates none of them,
  while `/<token>/careers/<id>/detail` states `datePosted` and
  `compensation`. Surveying only the list would reject the platform.
- **A stated timezone-local date can read as tomorrow in UTC.** Allow about a
  day of grace, and reject anything further ahead as a future go-live date
  rather than a publish date.
- **A single date shared by many postings is a backfill artifact.** Compare
  distinct-date count against row count: genuinely dated platforms show no date
  above roughly 1% share. Paycom showed 14%.
- **A readable slug is not always the board token.** Paylocity's token is a
  UUID, and the dataset stores the readable form, so its slugs cannot be used
  directly.
- **Rate limits are real and land on the machine running this.** These requests
  originate from the local IP, not from a hosted service.

## Reporting

State fill rates as measured, name the row groups or boards sampled, and mark
anything unverified as unverified. A shape you have not seen is not a finding.
