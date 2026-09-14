# Endpoints verified live

Each of these was called during the survey and returned the fields named. They
are recorded so the next run starts from a checked list rather than a guess.

| Platform            | Endpoint                                                                     | States                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Greenhouse          | `https://boards-api.greenhouse.io/v1/boards/<token>/jobs`                    | `first_published`, `updated_at`                                                                                                                                                 |
| Lever               | `https://api.lever.co/v0/postings/<token>?mode=json`                         | `createdAt`, `salaryRange`, `lists[]`, `salaryDescriptionPlain`                                                                                                                 |
| Ashby               | `https://api.ashbyhq.com/posting-api/job-board/<token>`                      | `publishedAt`, `compensation`, `workplaceType`, `isRemote`                                                                                                                      |
| ApplicantPro (page) | `https://<token>.applicantpro.com/jobs/`                                     | the numeric `domainId` its feed is keyed on — nothing else; the listing itself is client-rendered                                                                               |
| ApplicantPro (feed) | `https://<token>.applicantpro.com/core/jobs/<domainId>?getParams=<json>`     | `startDateRef`, `workplaceType`, `minSalary`/`maxSalary`/`payTypeFrame`, `jobUrl` — **the `getParams` blob is required**, and omitting it returns a PHP type error, not a 400   |
| BambooHR (list)     | `https://<token>.bamboohr.com/careers/list`                                  | job ids and titles, `isRemote`, `locationType` — **no date**                                                                                                                    |
| BambooHR (detail)   | `https://<token>.bamboohr.com/careers/<id>/detail`                           | `datePosted`, `compensation`, `location`                                                                                                                                        |
| JobDiva             | `https://www<N>.jobdiva.com/candidates/myjobs/getportaljobs.jsp?a=<account>` | XML: `issuedate` (to the minute), `location`, `division`, `ratemin`/`ratemax`/`rateper`, `onsiteflexibility`, `portal_url`. Keyless                                             |
| Workable            | `https://apply.workable.com/api/v1/widget/accounts/<account>?details=true`   | `published_on`, `created_at`, `telecommuting` (boolean), `city`/`state`/`country`, `shortcode`, `url`. The `spi/v3` API beside it answers 401 without a token and is not needed |
| Teamtailor          | `https://<token>.teamtailor.com/jobs.rss`                                    | `pubDate`, `remoteStatus`, `tt:location` city/country, `tt:department`. The sibling `/jobs.json` drops the last two                                                             |
| Recruitee           | `https://<token>.recruitee.com/api/offers/`                                  | `published_at`, `created_at`, `remote` (boolean), `salary.{min,max,period,currency}`, `location`, `careers_url`                                                                 |
| Pinpoint            | `https://<token>.pinpointhq.com/postings.json`                               | `workplace_type`, `compensation*`, `url` — **no date**; `/api/v1/jobs` needs an X-API-KEY, the `.json` feed does not                                                            |
| Trakstar Hire       | `https://<token>.hire.trakstar.com/jobfeeds/<token>`                         | RSS: `pubDate`, `job:locationCity/State/Country`, `job:positionType`. No salary, no remote flag                                                                                 |
| Oracle HCM          | `.../hcmRestApi/resources/latest/recruitingCEJobRequisitions`                | `PostedDate`, `WorkplaceTypeCode`                                                                                                                                               |
| UltiPro             | `.../JobBoardView/LoadSearchResults` (POST)                                  | `PostedDate`, `PayRange`                                                                                                                                                        |
| ADP                 | `.../careercenter/public/events/staffing/v1/job-requisitions`                | `postDate`, `payGradeRange`                                                                                                                                                     |
| Paylocity           | `.../recruiting/jobs/all/<uuid>`                                             | `PublishedDate`, `IsRemote`                                                                                                                                                     |
| Wellfound           | `https://wellfound.com/role/r/<slug>`                                        | posting links only; robots.txt permits `/role/` and `/jobs/`, disallows `/search`                                                                                               |

Endpoints that did **not** work:

- Cornerstone (`csod`) — 401.
- Zoho Recruit API — requires auth; the public portal returns HTML.
- Gem — no serving endpoint found; the public page is a JS shell.
- Greenhouse / Lever / Ashby board indexes and sitemaps — all 404. **There is no
  way to enumerate boards**, which is why `companies.parquet` matters.
- Wellfound `/company/<name>` — 403 to anything that is not a browser.
- Bullhorn's public jobs API is genuinely unauthenticated —
  `https://public-rest<cls>.bullhornstaffing.com/rest-services/<corpToken>/search/JobOrder`
  — and states `dateLastPublished`, `salary`, `payRate` and `employmentType`.
  But `cls` and `corpToken` are issued per customer by Bullhorn Support and
  appear only inside that customer's own career-portal config. There is no host
  pattern to derive them from and no index to enumerate. A **discovery**
  problem, not a reading one.
- Gusto (`jobs.gusto.com`) — 403 from bot protection.
- CATS (`api.catsone.com`) — 401.
- Homerun, Dover, Factorial — board pages carry no JSON-LD and no feed was found.
- Freshteam — every board subdomain resolves in DNS and then refuses the
  connection; freshteam.com answers 502. The product was discontinued.
