# Survey findings

Measured against `data/full` parts 0–12 of the Jobs-Dataset bucket, then verified
against live boards. Percentages are the share of postings in that part carrying
the field. Verify before relying on any of it — the dataset drifts, and it was
wrong in both directions when this was written.

## Platforms that publish a date

| Platform        |      Postings surveyed | Date field                                 | Notes                                                                                                                                                |
| --------------- | ---------------------: | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Greenhouse      |                203,958 | `first_published`                          | Dataset says 56%; **live boards say 100%** (1,246 postings, 10 boards)                                                                               |
| BambooHR        |                114,597 | `datePosted` (**detail only**)             | **yes, added.** List endpoint states no date; 8,326 boards, nearly double Greenhouse                                                                 |
| Ashby           |                 79,109 | `publishedAt` (54%)                        |                                                                                                                                                      |
| Breezy          |                 53,998 | `published_date` (43%)                     |                                                                                                                                                      |
| Workday         |                  ~1.5M | `startDate` (detail)                       | List gives only `postedOn`: "Posted Today" / "30+ Days Ago". Exact date needs the detail endpoint                                                    |
| Oracle HCM      |                697,154 | `PostedDate` (list)                        | `ExternalPostedStartDate` (63–87%) is detail-only                                                                                                    |
| SmartRecruiters |                477,790 | `releasedDate` (71%)                       | `compensation` on 14–16%, shape unverified                                                                                                           |
| UltiPro         |                354,010 | `PostedDate` (58%)                         |                                                                                                                                                      |
| Lever           |                 90,675 | `createdAt` (100%)                         |                                                                                                                                                      |
| ADP             |                359,348 | `postDate` (63%)                           |                                                                                                                                                      |
| Paylocity       |                160,187 | `PublishedDate` (40%)                      |                                                                                                                                                      |
| Personio        |                 71,294 | `createdAt` / `date_posted` (38%)          |                                                                                                                                                      |
| join            |                 28,894 | `createdAt` (100%)                         |                                                                                                                                                      |
| JobScore        |                  3,501 | **`opened_date`**                          | Not `posted_at`. Also `created_on`, `last_updated_date`                                                                                              |
| isolved         |                 14,624 | `startDateRef` (96%)                       | Posting pages also carry schema.org `datePosted`                                                                                                     |
| ApplicantPro    |                 40,652 | **`startDateRef`** (100% live)             | **yes, added.** An isolved product, sharing its field names — the dataset's `posted_date` is not what the feed calls it                              |
| JobDiva         | **not in the dataset** | `issuedate` — **to the minute**            | **yes, added.** Keyless XML portal feed. The finest-grained timestamp of any platform surveyed                                                       |
| Workable        | **not in the dataset** | `published_on`                             | **yes, added.** Keyless widget API. Repeats each job once per location under one `shortcode` — 77 rows for 65 jobs                                   |
| Teamtailor      | **not in the dataset** | `pubDate` (RSS)                            | **yes, added.** `/jobs.rss` on every career site, keyless. Also carries `remoteStatus` and structured locations that its `/jobs.json` drops          |
| Recruitee       | **not in the dataset** | `published_at`                             | **yes, added.** `/api/offers/` is public and the most complete feed of any platform here — date, remote boolean and structured salary in one request |
| Pinpoint        |          540 companies | schema.org `datePosted` (**posting page**) | **yes, added.** `/postings.json` is public and keyless but states no date at all — only `deadline_at`                                                |
| Trakstar Hire   |        1,497 companies | `pubDate` (RSS)                            | **yes, added.** The board page is client-rendered, but it links a plain RSS feed at `/jobfeeds/<token>` — whole board, one request, no key           |
| Jobvite         |                 35,478 | (75% dated)                                |                                                                                                                                                      |
| Zoho            |                 69,251 | `date_opened` (53%)                        | API needs auth; portal endpoint returns HTML                                                                                                         |
| Gem             |                  5,075 | `firstPublishedTsSec` (47%)                | Serving endpoint not found; public page is a JS shell                                                                                                |
| GoHire          |                  4,694 | `posted_timestamp` (13% in data)           | Posting pages state it far more often                                                                                                                |

## Platforms that publish salary

| Platform        | Field                                                                                |      Fill rate | Read today?                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------ | -------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADP             | `payGradeRange.{minimumRate,maximumRate}`                                            |            38% | **yes, added** — was in the response already being parsed                                                                                                     |
| UltiPro         | `PayRange` + `PayRangeCurrencyCode`                                                  |         55–58% | **yes, added** — detail page only                                                                                                                             |
| isolved         | `minSalary` / `maxSalary` / `payTypeFrame`                                           |            65% | via schema.org `baseSalary` on the posting page                                                                                                               |
| Dayforce        | `salary_min` / `salary_max` / `pay_type`                                             |         19–62% | no — and Dayforce states **no date at all**                                                                                                                   |
| ApplicantPro    | `minSalary` / `maxSalary` / `payTypeFrame`                                           |  most postings | **yes, added** — no currency field anywhere, so the figures are marked as dollars only when `iso3` says USA                                                   |
| Recruitee       | `salary.{min,max,period,currency}`                                                   |                | **yes, added** — the only platform surveyed that states currency as its own field, so PLN and EUR ranges survive intact                                       |
| Pinpoint        | `compensation_minimum/maximum/currency/frequency`, else the free-text `compensation` | 31% structured | **yes, added** — `compensation_visible: false` is the employer hiding pay, and is honoured                                                                    |
| BambooHR        | `compensation`                                                                       |            29% | **yes, added** — free text, not a range: `"$55,000 to $65,000 annually"` but also `"TBD"` and `"Volunteer (unpaid)"`, so it goes through the salary extractor |
| JobDiva         | `ratemin` / `ratemax` / `rateper`                                                    |           ~60% | **yes, added** — zeroed rather than absent when unstated, so a 0-0 pair is "not said", not free work                                                          |
| Lever           | `salaryRange` (31.5%), `salaryDescriptionPlain` (13.5%)                              |                | yes, both                                                                                                                                                     |
| join            | `salaryAmountFrom` / `salaryAmountTo`                                                |            31% | unverified                                                                                                                                                    |
| JobScore        | `formatted_public_compensation`, `public_salary_min/max`                             |                | yes                                                                                                                                                           |
| SmartRecruiters | `compensation`                                                                       |         14–16% | no — shape unverified, not guessed at                                                                                                                         |

## Remote flags

Prefer these over searching location text for the word "remote". A location can
read "CDC-Chamblee" for a fully remote job.

| Platform        | Field                                             |                                                              Fill rate |
| --------------- | ------------------------------------------------- | ---------------------------------------------------------------------: |
| Paylocity       | `IsRemote`, `IndeedRemoteType`                    |                                                                    40% |
| Ashby           | `workplaceType`, `isRemote`                       |                                                                    45% |
| JobDiva         | `onsiteflexibility` — 100 / 50 / 0                |                                                          stated on all |
| Workable        | `telecommuting` — a real boolean                  |                                                          stated on all |
| Recruitee       | `remote` — a real boolean                         |                                                          stated on all |
| Teamtailor      | `remoteStatus` — "remote" / "hybrid" / "none"     |                                                          stated on all |
| Pinpoint        | `workplace_type` — "onsite" / "remote" / "hybrid" |                                                                    60% |
| ApplicantPro    | `workplaceType` — "Onsite" / "Remote" / "Hybrid"  |                                           stated on most, null on some |
| Trakstar Hire   | `allows_remote` (41% in data)                     | **not in the RSS feed** — remoteness there comes from the posting text |
| Oracle HCM      | `WorkplaceType`, `WorkplaceTypeCode`              |                                                                    21% |
| Workday         | `remoteType` (detail)                             |                                                                 14–17% |
| Freshteam       | `is_remote`                                       |                                                                    11% |
| join            | `remoteType`, `workplaceType`                     |                                                                        |
| SmartRecruiters | `location.remote`                                 |                                                                        |

## Rejected, with evidence

- **Paycom** (528,000+ postings surveyed) — appears fully dated, but 14% share
  a single date against ~1% for genuinely dated platforms, and posting pages
  carry no date at all. A backfill artifact.
- **Dayforce** (178,087) — real salary data, **no date field anywhere**.
- **iCIMS** (283,884 postings — the single largest platform in the dataset) — the
  payload carries **no date, no pay and no remote field at all**. Not a gap in
  the crawl; there is nothing to read.
- **BambooHR's remote fields** — the dataset reports `isRemote` on 45% and
  `locationType` on all. Neither survives contact: across 40 live boards
  `isRemote` was null on **every** posting, including ones titled "(remote,
  Latin America)", and `locationType` 0/1/2 all turned out to be physical
  addresses rather than a remote flag. It picks which of `location` and
  `atsLocation` a posting populates. A field that is always null cannot tell
  "onsite" from "unstated", so remoteness there is inferred from the words.
- **Betterteam** (36,624) — states `salary` and `is_remote` on 53%, but **no
  date field anywhere**, and the board page carries no schema.org JobPosting.
- **Freshteam** (884 companies) — **the product is discontinued.** Board
  subdomains still resolve in DNS but no longer accept connections, and
  freshteam.com itself answers 502. Worth stating plainly: DNS resolving is not
  evidence a platform is alive, and this one would otherwise look like a network
  problem rather than a shutdown.
- **Paycor** (516 detections) — a live portal with 32 postings states **no date
  on the listing and none on any job page**, and carries no JSON-LD. The listing
  has an `updatedWithin` filter, so the server knows the dates and does not
  publish them; the filter is a hidden form field and returned all 32 unchanged
  for every value, so it cannot bracket them from outside.
- **Crelate** — public API v1 and v2 answer `410 Gone`; v3 requires a key.
- **Cornerstone (csod)** — API returns 401. Confirmed again in part 12: 73,054 postings with no
  date, pay or remote field surfaced.
- **Rippling** (29,158) — no date, pay or remote fields in the payload.

## Sharp edges found the hard way

- **Wellfound** has no board API, and `/company/<name>` answers 403 to anything
  that is not a browser. Its `/role/` browse pages serve and robots.txt permits
  them, but an unrecognised role slug returns **200 with 51 unrelated jobs**
  rather than 404 — filter results against the requested titles.
- **Board tokens are not derivable from company names** in general. "Alteva RCM"
  is `altevarcm`; "Machinify" is `machinifyinc` because `machinify` was taken.
  Try both stripping and adding suffixes.
- **The dataset does not know every platform.** It has no label at all for
  Teamtailor or Recruitee, both of which turned out to have clean, keyless,
  fully-featured board feeds — Teamtailor claims over 12,000 customers. A
  platform's absence from the survey is not evidence it is small or unreadable,
  only that this crawler never met it. Check a market-share list against the
  dataset's labels before concluding anything is covered.
- **`companies.parquet` is partial.** Alteva, Keeper Security and HomeTeams were
  absent — newer and smaller companies are the ones missing, and they are also
  the ones posting today.
