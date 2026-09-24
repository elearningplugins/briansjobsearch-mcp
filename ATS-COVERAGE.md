# How ATS coverage was built

Provenance for the platform list, the coverage figures, and the procedure for
adding the next one. Written because the numbers quoted elsewhere ("45% of
109,313 companies") invite a reasonable but wrong assumption about what this
code depends on.

---

## The dataset is research input — and, since the catalog, one shipped export

**This section changed with `catalog_boards`.** For everything before it, the
dataset was research input only. It is now also the source of one versioned,
checked-in export: `data/catalog/boards-v1.json.gz`, 91,431 boards across the 20
platforms this code can expand. Read [The board catalog](#the-board-catalog)
below for the boundary that keeps this from turning BJS into an aggregator.

The rest of this section still describes the dataset itself.

## The dataset is research input, not a dependency

Coverage percentages are measured against
[`Invicto69/Jobs-Dataset-bucket`](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket)
on Hugging Face — specifically `data/companies/companies.parquet`: **109,313
companies**, each labelled with the ATS it uses and its board slug.

**Nothing in `src/` reads it, and nothing reads it at request time.**
`scripts/catalogExport.ts` reads it offline, by hand, to build the shipped
catalog. Beyond that it was used three ways, all offline:

1. **To find out which ATS platforms exist at all** — its `ats` column has 32
   distinct values, which is where the candidate list came from.
2. **To size each platform** — the company counts that decide what is worth
   implementing.
3. **To get real slugs for testing** — `check:ats` probes hard-code employer
   boards found this way.

`expand_boards` still only ever reaches boards it is *handed* — by a search
result, by name, or now by the catalog. If the dataset vanished tomorrow every
route in still works; the catalog would simply stop being refreshed, and would
age into a shorter list of boards that still exist.

### Fields used

| Column | Used for |
| --- | --- |
| `ats` | Which platform a company uses — the taxonomy |
| `slug` | Board token, e.g. `harvey`, `gympass` |
| `career_url` | Where the slug alone is not enough — Paylocity's UUID and Workday's `tenant.wdN/site` both live here |
| `name`, `country`, `industry` | Sampling and sanity checks only |

The bucket also holds `data/full/` and `data/minimal/` — ~36GB of actual job
records with `posted_at`, `status` and `close_time`. **Deliberately unused.**
Consuming it would make this a job database, which is exactly the design the
project rejected.

---

## How a platform gets added

The same procedure produced all thirteen. It is mechanical, and the order
matters — each step is cheaper than the next.

**1. Is there a documented board API?**
Greenhouse, Lever, Ashby, SmartRecruiters and Breezy all publish one. Fetch it
and look for a publish timestamp.

**2. Does the listing page embed the data?**
Fetch the `career_url` with plain HTTP and search the HTML for the current year,
then look at which field owns it. This found Paylocity (`"PublishedDate"` inside
an embedded `Jobs` array) and join.com (`__NEXT_DATA__`).

```bash
curl -s "$CAREER_URL" | grep -oE '"[A-Za-z]+":"20[0-9]{2}-[0-9]{2}-[0-9]{2}[^"]*"' | sort -u
```

**3. Does a *posting* page carry it, when the listing does not?**
Personio and Jobvite expose `datePosted`; Rippling exposes `createdOn`. This
costs one request per posting, so it is bounded (`MAX_RIPPLING_DATE_LOOKUPS`).

**4. What does the page actually request?**
When the page is JavaScript-rendered, guessing endpoint paths does not work — it
was tried and every guess 404'd. Drive a headless browser and record the network
instead. This is how ADP, the largest platform, was found after being written
off:

```js
page.on("response", r => { /* keep JSON responses containing a date */ });
await page.goto(careerUrl, { waitUntil: "networkidle" });
```

**5. If there is no date, stop.**
A platform that will not say when a job was posted cannot answer the only
question this tool asks. Paycom reached step 4 with a working API and a JWT
conveniently sitting in the page HTML — and was rejected because `postedOn` was
empty on every posting across every company tried.

### The four largest platforms still unsupported, and why (2026-08-26)

Probed again after the dataset's label counts named them as the biggest gaps.
Recorded here so the next person does not repeat the probing.

| Platform | Companies | What a plain request gets | Verdict |
| --- | ---: | --- | --- |
| Paycom | 6,467 | nothing — the portal returned zero bytes to a plain client | Already rejected above: the API exists and its dates are empty. Volume does not rescue a platform with no timestamp. |
| Betterteam | 3,471 | `<title>Quick security check</title>` | Behind a bot challenge. Needs a browser, which puts it in the same class as Wellfound. |
| iCIMS | 1,741 | one 357KB catch-all page for `/jobs`, `/jobs/rss` and `/jobs/feed` alike | No feed, despite the paths answering 200. Would need per-posting parsing at best. |

Dayforce is supported through its anonymous `/api/{tenant}/V1/JobFeeds` endpoint,
which publishes `DatePosted` and does not require rendering the candidate portal.

### Then, before it counts as supported

- A fetcher in `FETCHERS`, and a `boardFromUrl` branch so search hits resolve to it.
- Unit tests with a stubbed response, including the platform's own quirks —
  Workday's page-size-20 limit, its `"Posted 2 Days Ago"` prose, `30+` refused.
- An entry in `scripts/checkAts.ts` pinned to a real employer board.
- Confidence set honestly: `high` for a real timestamp, `medium` for
  day-resolution prose, `low` for undated.

---

## What the coverage figure does and does not mean

**"26 platforms, 89,583 of 109,314 companies (82%)"** means: 82% of the
companies *in that dataset* use a platform this can expand.

Two of the twenty-four are not in that count at all. The dataset has no label
for Teamtailor or Recruitee, so every company on them falls outside both the
numerator and the denominator — the real figure is higher than 82%, by an amount
this dataset cannot measure. Teamtailor alone claims more than 12,000 customers.
That is the "may miss platforms entirely" caveat below, met in practice.

It does **not** mean:

- 82% of jobs. Company count is not job count; a Workday enterprise board and a
  two-person Breezy board count the same.
- 82% of what a user will find. `expand_boards` only reaches employers a search
  surfaced first, so real coverage in a session is far lower and depends
  entirely on what the search returned.
- 82% of the market. The dataset is itself a sample and may miss platforms
  entirely — the figure is a lower bound on what is missing.

The honest one-line version: *of the companies we can name, we can read the
boards of four in five.*

### The largest single platform is not the one you would guess

BambooHR accounts for **8,326** of those companies — nearly double Greenhouse's
4,514, and more than any other platform bar join.com. It was excluded from this
tool for a long time on the grounds that its board listing states no date, which
is true and beside the point: `datePosted` is on the per-posting detail
endpoint. Reading the listing alone rejects the platform; reading one posting
accepts it.

That is worth stating plainly because it is the most expensive mistake available
here. A platform dismissed on a summary costs every company on it, and nothing
in the output ever says so — the jobs simply are not there.

---

## The three harnesses, and what each actually proves

| Command | Proves | Status |
| --- | --- | --- |
| `npm test` | The parsers handle known response shapes. Network stubbed. | 200 pass |
| `npm run check:ats` | Every platform's contract still holds, live. | 13/13 healthy |
| `npm run compare` | How this compares to the site over the same employers. | 40 found / 0 missed / 0% dead |
| `npm run validate` | Recall against the site's full 38-query fan-out. | **never produced a clean number** |

The last one is the gap. It is built and tested, but every attempt to run it has
been rate-limited before completing, so the original acceptance bar — recall
≥ 70% against the site — remains **unmeasured**. Dead-link rate (0%) and
precision (100%) are measured.

---

## Reproducing the research

```bash
curl -L -o companies.parquet \
  "https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/companies/companies.parquet"

python3 -c "
import pyarrow.parquet as pq, collections
t = pq.read_table('companies.parquet', columns=['ats','slug','career_url'])
print(collections.Counter(r['ats'] for r in t.to_pylist()).most_common())"
```

That listing is the starting point for both the platform diff in
`IMPROVING-BRIANSJOBSEARCH.md` and the priority order used here.


---

## The board catalog

`catalog_boards` ships the board list the ATS APIs do not publish. It exists
because of a constraint that is easy to state and easy to forget:

> There is no global "search Ashby for QA" API. Every one of these platforms
> publishes **one board per company** and nothing else. A role only reaches an
> ATS once something has revealed which board tokens exist.

Until now that something was a search engine, and search ranks on accumulated
links — so a board nobody has linked to is invisible, and so is every posting on
it. That is precisely how a QA run missed Second Nature's Staff QA role: the
board was fine, the posting was fine, nothing had ever revealed the token
`second-nature`.

### What it stores, and what it must never store

| Stored | Never stored |
| --- | --- |
| Platform, board token, company name | Any posting |
| Industry, country | Any job title |
| A career URL, only when the token cannot reproduce it | Any timestamp, salary, or status |

The catalog is a **hint index**, not a source of truth. Nothing in it is ever
reported to a user as a fact about a job. Every posting and every timestamp
still comes from a live ATS fetch through `expand_boards`, exactly as before.

That is the property worth defending: a row that has gone stale costs one
wasted HTTP request and a warning. It cannot produce a wrong answer, only a
missed one — and a missed one is what the search-only design already produced.
Recall decays as the export ages; correctness does not. The day this file
starts holding postings is the day BJS becomes a job database with all the
upkeep that implies, and it should not be that day.

### Coverage, and how it is stated

91,431 boards, from 109,314 dataset rows. 17,865 rows are dropped for having no
slug or an ATS with no fetcher here, and 18 repeat a `source:token` already
seen.

| Platform | Boards | | Platform | Boards |
| --- | ---: | --- | --- | ---: |
| join | 16,692 | | breezy | 2,518 |
| adp | 10,517 | | ashby | 2,477 |
| bamboohr | 8,326 | | applicantpro | 2,422 |
| paylocity | 6,810 | | gohire | 1,998 |
| personio | 5,461 | | lever | 1,954 |
| smartrecruiters | 5,137 | | rippling | 1,469 |
| jazzhr | 4,776 | | jobvite | 545 |
| greenhouse | 4,514 | | pinpoint | 540 |
| workday | 4,454 | | jobscore | 215 |
| zoho | 4,250 | | ultipro | 3,214 |
| isolved | 3,160 | | | |

**Workable, Recruitee, Teamtailor and JobDiva are expandable here but absent
from the dataset** — four of the 26 platforms. They stay search-only. So does
every employer the dataset never had, which is many: the catalog is a partial
list of employers and every response says so, with the slice size it actually
covered. "The catalog knows 608 Ashby software boards in the US and I read the
first 50" is an honest sentence; "there are no QA jobs" is not.

`NextGig-Rocks/global-job-postings-multi-ats` was evaluated as a second spine
and rejected: no board tokens, no apply URLs, no Zoho, and a June 2026 snapshot
of postings rather than boards. At most it is a company-name list for the four
platforms above, which still leaves the tokens to resolve.

### A second source: ats-scrapers

[`kalil0321/ats-scrapers`](https://github.com/kalil0321/ats-scrapers) (MIT)
publishes board lists per platform — `name,slug,url` — regenerated by its own
CI rather than frozen at an export date. Twenty-one of its forty-six platforms
map onto sources this tool can read, and they carry 32,187 boards the parquet
never had:

| | parquet only | with ats-scrapers |
| --- | ---: | ---: |
| Total boards | 93,833 | **126,020** |
| workable | 1 | 4,752 |
| teamtailor | 0 | 1,464 |
| recruitee | 0 | 1,164 |
| greenhouse | 4,516 | 7,060 |
| ashby | 2,478 | 3,840 |

Their `slug` is not always a token — the Workday rows carry `23andme/23`, the
UKG rows carry an entire URL — so the `url` column decides, through the same
`boardFromUrl` that reads a search hit, and the slug is only a fallback. A file
listing another platform's URL is dropped rather than misfiled.

It does not cover Zoho Recruit at all, which is where this catalog's 4,250 Zoho
boards and the regional data centres remain ours alone. The traffic runs both
ways: we hold 4,245 SmartRecruiters boards their list lacks, plus isolved,
gohire, jobscore, applicantpro and jobdiva entirely.

```sh
npm run catalog:export -- --ats-scrapers          # fetches their CSVs
npm run catalog:export -- --ats-scrapers ./dir    # or reads a local copy
```

### And any other registry that names boards by URL

[`colophon-group/jobseek`](https://github.com/colophon-group/jobseek) (MIT code;
its *job data* is CC BY-NC, which is why only the board registry is read here)
publishes `apps/crawler/data/boards.csv`: 6,575 boards, each verified and
configured for extraction. Ours recognises 4,612 of them as ATS boards and
already held 4,003, so it contributed 593 — deeper than ours rather than
broader, which is the opposite of ats-scrapers.

```sh
npm run catalog:export -- --boards-csv <path-or-url>   # repeatable
npm run catalog:export -- --companies-csv <path-or-url> # names for company_slug
```

jobseek names a board only by `company_slug`, so its `companies.csv` supplies
the display name: a board ships as "BAE Systems", not "bae-systems". Rows an
earlier refresh shipped under the slug are corrected the next time the
registry lists them.

The columns are found rather than configured: every registry of this kind has
its own shape — `name,slug,url` here, `company_slug,board_slug,board_url,...`
there — but all of them name boards by URL, and a URL is the one thing this
tool already knows how to read.

The 1,963 rows of theirs that resolve to no board are the interesting number.
They are employer-hosted career pages — JSON-LD, rendered DOM, Next.js data,
even PDFs — which is a coverage class this tool cannot see at all.

### Refreshing it

```sh
curl -L -o companies.parquet \
  "https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/companies/companies.parquet"
BJS_PARQUET=./companies.parquet npm run catalog:export
```

Needs python with `pyarrow` (`BJS_PYTHON` points at the interpreter). Writes
`data/catalog/boards-v1.json.gz` — 2.4 MB, shipped in the npm package, loaded
lazily in about 175 ms and then held in memory. No network at request time, no
credentials, no Hugging Face dependency for anyone installing this.

Refreshing the catalog is a release, which is the honest cadence for a list
that ages by the week rather than by the hour.

The weekly `refresh catalog` workflow imports the maintained ats-scrapers and
jobseek registries into the shipped catalog and opens a pull request when the
catalog changes. When the parquet snapshot is unavailable, `catalog:export`
uses the existing shipped catalog as its baseline, so scheduled refreshes add
newly published boards without discarding the snapshot's metadata.


---

## Learned boards

The shipped catalog decays. It holds what the dataset held on export day, and
re-exporting will not add a small consultancy the dataset never had.

Numentica is the case that made this concrete. It posts on Zoho Recruit at
`numentica.zohorecruit.com`, and on 2026-08-26 it had a Dynamics 365 role posted
that day. Search could not reach it — twenty Zoho portals came back for the
exact title phrase and none was Numentica, because ranking rewards accumulated
links and the posting was minutes old. The catalog could not reach it either: it
is not among the 4,250 catalogued Zoho boards. Naming the company found the
board in five seconds. Nothing remembered it, so the next run would have failed
in exactly the same way.

So every board this tool actually reaches is now written down:

```
~/.local/state/briansjobsearch/learned-boards.jsonl     # $XDG_STATE_HOME honoured
BJS_LEARNED_BOARDS=/some/path.jsonl                     # or point it somewhere
BJS_LEARNED_BOARDS=off                                  # or remember nothing
```

One JSON object per line, and this is the whole of it:

```json
{"source":"zoho","token":"numentica","name":"Numentica",
 "first_seen":"2026-08-26T14:53:50.362Z","last_seen":"2026-08-26T14:53:52.465Z"}
```

**Boards, never postings** — the same line the shipped catalog holds, and the
reason neither is a job database. A record is a platform, a token, a name and
two dates. No title, no timestamp, no salary. A record that has gone stale costs
one wasted request and a warning; it cannot produce a wrong answer.

Written by `expand_boards` for every board that answered, and by name
resolution for every board it resolved. Read back in front of the shipped rows,
because a board proven to answer deserves the first page. Bounded at 20,000
records — roughly a megabyte — dropping the least recently seen first. Failing
to write is never an error a run sees: a read-only install still works, it just
does not learn.

The two halves run in opposite directions, which is the point:

| | Shipped catalog | Learned boards |
| --- | --- | --- |
| Source | Hugging Face dataset export | this tool's own runs |
| Direction | decays as it ages | compounds as it is used |
| Knows industry/country | yes | no — and never guesses |
| Refreshed by | a maintainer re-exporting | using the tool |

`catalog_boards` reports the two counts separately, because "91,431 boards, 3 of
them learned here" is a different claim from "91,434".


---

## Discovering boards without a search engine

Three routes were added after a Dynamics 365 posting on an uncatalogued Zoho
board proved unreachable by any amount of searching. In cost order:

**1. Vendor cross-company search.** SmartRecruiters and Workable both run a
keyword-searchable index across every company on the platform, keyless:

```
jobs.smartrecruiters.com/sr-jobs/search?keyword=dynamics%20365
  -> 877 results, each with company.identifier (the board token)
     and releasedDate (an authoritative timestamp)
jobs.workable.com/api/v1/jobs?query=dynamics%20365
  -> 329 results with `created` and full job objects
```

A posting 84 minutes old came back from the first, with no search engine
involved. This contradicts the premise that no global search exists — for two
platforms it does, and both hand back board tokens. **Not yet implemented**;
recorded here because it is the highest-value discovery channel found so far.

**2. `scan_site` — the company's own website.** Nobody publishes an index of
board tokens, but company domains are everywhere. See `src/core/siteScan.ts`.
It reads the markup, then the site's own scripts, and it recognises a career
site an ATS serves on a custom domain by what serves it rather than by its
hostname.

**3. Learned boards.** Whatever any route reaches is remembered — see the
section above.

What none of them solve: a brand-new posting on a board nobody has ever
reached, where the company is not named. No index anywhere holds it — not
Google's, not Common Crawl's (queried directly: `numentica.zohorecruit.com` has
zero captures across the June, July and August 2026 indexes, and neither do two
other Zoho portals Google had indexed that day), and not the vendor's own,
because Zoho runs no cross-portal search.


---

## Social and community sources, measured (2026-08-26)

Asked which networks are worth reading for board pointers. All four were tested
rather than reasoned about, and only two are worth anything.

| Source | Access | Yield | Verdict |
| --- | --- | --- | --- |
| **Hacker News** | Algolia index, keyless, dated | 15 requests → 1,228 comments → **525 boards, 230 new** | Built. The richest source found. |
| **Bluesky** | curated feeds, keyless | 21 requests → 1,560 posts → 26 boards, 7 new | Built. Small but live, and it found GSK, BMS and Wellcome. |
| Mastodon | public hashtag timelines, keyless | ~1 board link per 40 posts | Not built. Same density as Bluesky, but spread across many instances, so it costs a request per instance per tag for the same trickle. |
| Discord | none | — | Not possible. |

**Discord has no route at all.** Every endpoint answers 401 without a bot
token, a bot must be invited to each server individually, and there is no
cross-server search of any kind. `widget.json` is the one unauthenticated
endpoint and servers disable it by default. This is the OAuth problem plus a
per-server installation problem, and it is not worth revisiting.

**Northsky needs no integration.** `northsky.social` is an AT Protocol service,
and its accounts resolve through the ordinary public AppView — searching for
them on `public.api.bsky.app` returns them. Anything its members post is
already reachable through `discover_bluesky`. The same holds for any other AT
Protocol community: federation means one reader covers them all.

### Why Hacker News needs a check the others do not

People type these links by hand into comments that are often years old, so
roughly a quarter of them do not resolve — a platform's own blog, or a company
that has since closed its board. Every candidate is read once before it is
kept, and what fails is reported. A measured run: 187 candidates, 12 rejected,
175 kept.

That also produced a fix that matters everywhere. `jobs.ashbyhq.com/blog` and
`/careers` parsed as boards called "blog" and "careers", because a company's
token is the first path segment on those platforms. Any route that reads links
out of prose would have created them. `boardFromUrl` now refuses a short list of
segments that are a platform talking about itself — short on purpose, because
"notion", "discord" and "careerbuilder" are all real boards.
