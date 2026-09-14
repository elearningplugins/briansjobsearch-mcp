# ats-payload-survey

Surveys what ATS platforms actually publish, by reading raw job-board payloads
at scale from the public [Jobs-Dataset bucket](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket),
then verifying each conclusion against a live board.

Use it when deciding which ATS platforms a job-search tool should support, or
auditing whether an existing integration reads every field a platform already
sends it.

## Contents

| Path                               | What it is                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| `SKILL.md`                         | The procedure, and the traps that produced wrong answers                              |
| `references/findings.md`           | Measured results per platform: date, pay and remote fields with fill rates            |
| `references/verified-endpoints.md` | Endpoints called live and what they returned                                          |
| `scripts/survey-part.sh`           | Downloads one `data/full` part, inventories every platform's fields, deletes the file |
| `scripts/board-tokens.sh`          | Extracts board tokens per platform from `companies.parquet`                           |

## Quick start

```bash
python3 -m venv /tmp/pqenv && /tmp/pqenv/bin/pip install -q pyarrow
scripts/survey-part.sh 0        # then 1, 2, ... 12 — sequentially, never in parallel
```

Each part is about 1.2 GB and is deleted after it is read. The full sweep covers
5.2M postings across 13 parts.

## The one rule

The dataset is a map of where to look, not a witness to what a platform
publishes. It was wrong in **both** directions when this was written: four
platforms were nearly rejected on a summary that one live request reversed, and
five platforms already integrated were ignoring fields sitting in responses they
were already parsing. Verify before writing a parser.
