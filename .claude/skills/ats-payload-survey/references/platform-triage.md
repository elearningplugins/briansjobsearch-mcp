# Triaging a market-share list

A tech-detection list (BuiltWith and similar) is the best correction available
for the HuggingFace survey, which has no label at all for platforms as large as
Teamtailor. But it answers a different question than the one being asked.

**It detects installed technology, not job boards.** Several of the largest
entries are not places a job is ever posted, and chasing them wastes the effort
that should go to platforms that are.

Counts below are aggregated across four regional lists (US, UK, DE, AU-ish),
which is why they differ from any single one.

## Not a job board at all

Roughly 1,700 detections, none of which can yield a posting.

| Platform      | Count | What it actually is                                                                                                                                                 |
| ------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Herefish      |   846 | Bullhorn Automation — recruiting workflow and messaging automation. Its presence means the company runs **Bullhorn**, so the board to chase is Bullhorn's, not this |
| Submittable   |   390 | Submission management for grants, contests and applications. Not hiring                                                                                             |
| Phenom People |   226 | A career-site experience layer in front of another ATS. The postings belong to whatever sits behind it                                                              |
| Paradox       |   223 | Conversational AI ("Olivia"). A chat widget over another ATS                                                                                                        |
| TextRecruit   |    59 | SMS messaging                                                                                                                                                       |

The lesson generalises: before writing a parser, confirm the platform is where a
posting _lives_ rather than something bolted onto the page where one is shown.

## Job-board software, not company boards

`Smartjobboard`, `Jobboard.io`, `JobBoard.com`, `Recruiter Sites`, `Talos360`
and similar sell software for _running a job board_. Each install is a separate
site with its own schema. There is no shared API to write against, and the
postings are usually aggregated from elsewhere anyway.

## Discontinued

- **Freshteam** — DNS resolves, connections refuse, freshteam.com answers 502.
- **Google Hire** — shut down in 2020.

## Relevance is a real criterion

The US SMB tier - talentReef, Hireology, CareerPlug, ApplicantStack - is large
by install count and made up overwhelmingly of hourly retail, restaurant and
car-dealership roles. Weigh install count against what the tool is actually
being asked to find before spending effort there.

## Reachable but gated

| Platform        | Count | What blocks it                                                                                                                          |
| --------------- | ----: | --------------------------------------------------------------------------------------------------------------------------------------- |
| SuccessFactors  | 1,712 | Career portals are session-driven and carry a per-tenant CSRF token (`_s.crb`). No RSS, no JSON feed, and each tenant's site differs    |
| Haufe (umantis) | 2,523 | Tenants are opaque numbers (`recruitingapp-2814.umantis.com`), the listing is client-rendered, and there is no way to enumerate tenants |
| Gupy            |   323 | Official API needs a Bearer token; career pages are a JS shell                                                                          |
| Loxo            |   345 | API requires a key                                                                                                                      |
| Zoho Recruit    |   135 | API needs auth; the public portal returns HTML                                                                                          |
| Crelate         |   264 | Public API v1 and v2 answer 410 Gone; v3 requires a key                                                                                 |

These are not rejected on principle — they are expensive, and each would be a
bespoke, fragile scraper serving mostly one language region. Weigh that against
what the tool is for before starting.

## Worth doing, and why they were missed

Both of these were already being _searched_ and could not be _expanded_, so a
search hit returned one posting instead of a whole board. Neither appears in the
HuggingFace dataset under any label.

| Platform   | Count | Feed                                                                         |
| ---------- | ----: | ---------------------------------------------------------------------------- |
| Teamtailor | 1,411 | `/jobs.rss` on every career site, keyless                                    |
| Recruitee  |   631 | `/api/offers/` — public, and the most complete feed of any platform surveyed |

## Staffing portals are worth more than their count

JobDiva sits mid-table on every list and was the best single addition made from
them. Its portal feed is keyless XML with `issuedate` to the _minute_ — the
finest timestamp of any platform surveyed — plus a real rate range and a remote
flag. One portal returned 19 QA and DevOps roles posted in the previous 72 hours.

The reason to weight these above their share: contract and W2 roles are exactly
what general search ranks worst, because one requisition is syndicated across
dozens of aggregators and the agency's own portal is outranked by copies of
itself. A count of installs understates a platform whose postings search cannot
surface.

JobDiva also shows the discovery question is separate from the reading one.
Its `a` account token is opaque, like Bullhorn's — but JobDiva hosts every
client on its own numbered hosts and puts the token in the portal URL in the
open, so one posting link reveals the whole board. Bullhorn's identical-looking
token is buried in a self-hosted config on the customer's own domain, and that
single difference is why one is supported and the other is not.

## Three states, not two

"Supported" and "unsupported" is too coarse. A platform sits in one of three
states, and the middle one is easy to miss:

1. **Expandable** — one request yields the whole board, so a single stale search
   hit reaches everything that company posted today.
2. **Verifiable but not expandable** — no board feed, but each posting carries
   schema.org `JobPosting`, so `verify_jobs` reads it correctly. A search hit
   yields _that_ posting, dated and complete, and nothing else on the board.
3. **Neither** — the posting states no date anywhere, so it can be found but
   never ranked as new.

CareerPlug is a clean example of the middle state: no board feed could be found,
but a posting page carries `datePosted` and reads end to end, title, employer
and exact timestamp. Do not record such a platform as "missing" — the loss is
board expansion, not the job.

The third state is the one worth rejecting outright. **Paycor** is there: 32
postings across a live portal, no date on the listing, none on any job page, and
no JSON-LD at all. Its listing does carry an `updatedWithin` filter, which means
the server knows each date and simply never publishes it — but the filter is a
hidden form field and returned all 32 jobs unchanged for every value tried, so
it cannot be driven from outside to bracket the dates.

## Bullhorn, and why a public API is not enough

Bullhorn is worth its own note because it looks like an easy win and is not.
Its public jobs API is genuinely unauthenticated and rich —
`public-rest<cls>.bullhornstaffing.com/rest-services/<corpToken>/search/JobOrder`
states `dateLastPublished`, `salary`, `payRate` and `employmentType`. But `cls`
and `corpToken` are issued per customer by Bullhorn Support and live only inside
that customer's own career-portal config, which is self-hosted on the company's
own domain. Nothing derives them from a company name, and nothing enumerates
them.

So the blocker is discovery, not reading — the same shape as Alteva RCM, where
the board was easy and the token was the problem. Worth revisiting only with a
way to harvest tokens from portal pages already being fetched.

**Check the searched list and the expandable list separately.** They are not the
same set, and a platform can sit in the first for a long time without anyone
noticing it is missing from the second.
