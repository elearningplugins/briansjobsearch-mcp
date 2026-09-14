# Improving briansjobsearch.com

Scoped to what the site _is_: a generator of `site:`-targeted Google searches with
a recency filter. Everything below either adds a source to that boolean search or
fixes one that is aimed at the wrong domain. Measured, not assumed.

---

## 1. Six ATS platforms the site does not search at all

Diffed the site's 43-source list against the 32 platforms in the public
[companies dataset](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket)
(109,313 companies, ATS-labelled).

|  Companies | Platform   | Suggested clause                                                   |
| ---------: | ---------- | ------------------------------------------------------------------ |
| **16,692** | join       | `site:join.com`                                                    |
|  **5,461** | personio   | `site:jobs.personio.de` (see §2 — the current clause misses these) |
|  **3,471** | betterteam | `site:betterteam.com`                                              |
|  **3,160** | isolved    | `site:isolvedhire.com`                                             |
|  **1,998** | gohire     | `site:jobs.gohire.io`                                              |
|        143 | recooty    | `site:careerspage.io`                                              |
| **30,925** |            | **28.3% of the dataset**                                           |

**join.com is the single biggest gap** — larger than Greenhouse (4,513), Lever
(1,954) and Ashby (2,477) _combined_ in that dataset. Verified indexed:

```
site:join.com "Product Manager"
  → join.com/companies/superchat/16574593-product-manager-or-core-m-f-d
  → join.com/companies/sardinasystems/16507318-product-manager
  → join.com/companies/paretos/7053524-product-manager-f-m-d
```

Real postings, real companies, currently invisible to the site. Its skew is
European (Berlin, remote-EU), which also fits the site's existing location
filters for UK/Germany/France.

These fit the existing "Other ATS's" bucket without touching the UI:

```
(site:join.com OR site:betterteam.com OR site:isolvedhire.com
 OR site:jobs.gohire.io OR site:careerspage.io)
```

---

## 2. One source is aimed at the wrong domain

The site searches `site:personio.com`. Personio postings live at
`{company}.jobs.personio.de` (and `.com`/`.eu` variants) — a different registrable
domain, so the current clause does not match them:

```
site:jobs.personio.de "Engineer"
  → f24.jobs.personio.de/job/2503682
  → peter-park.jobs.personio.de/job/2655559
  → getec-holding.jobs.personio.de/job/2668093
```

5,461 companies. Changing the clause to
`(site:personio.com OR site:jobs.personio.de OR site:jobs.personio.eu)` recovers
them.

**Checked and fine:** `trakstar.com` matches `hire.trakstar.com`, and
`rippling.com` matches `ats.rippling.com`, because `site:` includes subdomains.
Those are correct as written.

**Optional:** Workable has two indexed surfaces — `jobs.workable.com` (covered)
and `apply.workable.com` (not). They overlap; one role appeared in both. Adding
`apply.workable.com` widens coverage but with duplication.

---

## 3. Negative operators in the queries are unreliable

The Lever clause appends `-jobgether` to filter out a reposter. **Negative terms
are frequently ignored.** Tested directly:

- A search for `-"new grad"` returned **eight New Grad postings out of eight**.
- In a live QA-automation search, **23 of 23** results inside the window were
  Jobgether reposts, despite the exclusion.

Nothing in the site's architecture can fix this — it is a search-engine
behaviour. Worth knowing that the `-jobgether` clause is probably not doing what
it looks like it does, and that reposters are still reaching users.

---

## 4. Search operators that do not work

Tested, so they need not be tried:

| Operator                        | Result                                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `after:2026-08-22`              | Not honoured. Matches "2026" as a string in job titles, surfacing New Grad and internship postings.                                                  |
| `inurl:jobs/87`                 | Ignored entirely.                                                                                                                                    |
| Current year in the query       | Inert for job postings — the only postings containing a year are graduate and internship roles.                                                      |
| `"posted in the past 24 hours"` | **Actively harmful.** Median result age moved from 23 days to **1,143 days**: a rare literal phrase selects for the oldest, highest-authority pages. |

`&tbs=qdr:` remains the only working recency control. The site already uses it.

---

## 5. `qdr:d` is a crawl date, not a posting date

Three postings a date-filtered Google search labelled as fresh, checked against
the ATS's own timestamp:

| Google said              | ATS says                | Error   |
| ------------------------ | ----------------------- | ------- |
| Wellhub — 23 hours       | **34 hours**            | 1.5×    |
| Power Digital — 20 hours | **410 hours** (17 days) | **20×** |
| Harvey — 9 hours         | **264 hours** (11 days) | **29×** |

`qdr:d` restricts to pages _indexed_ in the last day. A months-old posting
re-enters that set whenever Google re-crawls it.

This is not a reason to stop using it — it is still the best recency signal a
search engine offers, and still beats LinkedIn's documented 6–72 hour feed lag.
But _"postings from the last 24 hours"_ is not literally what the filter returns,
and roughly a quarter of what it surfaces is already closed (measured: 5 of 21
fetched; 50% in a second sample).

---

## 6. Weekend posting collapse

Measured across 8,944 boards:

```
Mon 3,650 · Tue 3,130 · Wed 3,250 · Thu 3,053 · Fri 3,123
Sat   273 · Sun   207
```

**~12× fewer postings at weekends.** A user searching Sunday evening on the
default 24-hour filter sees almost nothing and concludes the tool is broken.

Cheapest fix inside the current design: default the time filter to 72 hours on
Saturday and Sunday. One line, no new infrastructure.

---

## 7. Suggested priority

1. **Add `join.com`** to the ATS list — 16,692 companies, verified indexed,
   biggest single gap. (§1)
2. **Fix the Personio clause** to `jobs.personio.de` — 5,461 companies currently
   unreachable by a clause that looks correct. (§2)
3. **Add the other four** — betterteam, isolvedhire, gohire, careerspage — into
   the existing "Other ATS's" bucket. (§1)
4. **Weekend default** of 72 hours. (§6)
5. Consider dropping or re-labelling `-jobgether`, which does not work. (§3)

Items 1–3 are additions to one list and cost nothing at runtime, since the user's
browser executes the search.

---

## What was not measured

- Whether each new domain's _Google-indexed_ posting count is proportional to its
  company count in the dataset. Indexing was confirmed for join.com and
  jobs.personio.de; betterteam, isolvedhire, gohire and careerspage were
  identified from the dataset but their indexed volume was not sampled.
- Overlap between the six new sources and existing ones.
- The dataset's own completeness — it may miss ATS platforms entirely, so this is
  a lower bound on what is missing, not an exhaustive list.

---

## 8. Job sources that are not an ATS at all

Every one of the site's 43 sources is either an ATS domain or a URL-shape guess
(`site:careers.*`). Whole categories of hiring never touch an ATS. Each candidate
below was checked live on 2026-08-24 for three things a `site:` clause actually
needs: the domain is reachable, `robots.txt` lets Googlebot have the posting
pages, and postings live at their own stable URL rather than behind a search box.

### Recommended — verified on all three

| Source                          | Per-posting URL shape   | Evidence                                                                                                | Suggested clause                |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **governmentjobs.com** (NEOGOV) | `/jobs/{id}-{n}/{slug}` | Server-rendered; `robots.txt` names Googlebot under `Allow: /` while `User-agent: *` gets `Disallow: /` | `site:governmentjobs.com/jobs/` |
| **jobs.ac.uk**                  | `/job/{ID}/{slug}`      | Sitemap `sitemap0.xml`, `lastmod: 2026-08-24`, **2,130 live job URLs**                                  | `site:jobs.ac.uk/job/`          |

`governmentjobs.com` is the largest single gap here — NEOGOV is how most US city,
county and state government hiring is published, and none of it appears on any
of the 43 domains. `schooljobs.com` is the same platform for K-12 and rides the
same clause pattern if wanted.

That Googlebot is explicitly allow-listed while everything else is blocked is the
point: this is a domain that is _only_ reachable the way the site works — through
Google — which is why direct-fetch tooling has written it off.

### ai-jobs.net — aggregator, not a place you apply

Initially listed above as first-party. It is not. Its Apply button is a 302 out to
the employer's own ATS. Twelve postings sampled from the front page:

```
OUT -> https://aconium.jobs.personio.de/job/2647793
OUT -> https://university-ue.jobs.personio.com/job/2523845
OUT -> https://cbcka.jobs.personio.de/job/998208
OUT -> https://ghd-deutschland-gmbh.jobs.personio.de/job/2686382
OUT -> https://assaia.jobs.personio.com/job/2703119
OUT -> https://job-boards.greenhouse.io/similarweb/jobs/8152675
OUT -> /account/                                    ← sign-in wall, 1 of 12
```

Eleven of twelve terminate on a first-party ATS. No application is submitted on
ai-jobs.net. It belongs with `builtin` and `glassdoor` — `aggregator: true`, kept
but always losing to a first-party hit in dedupe.

**Nine of those twelve landed on `*.jobs.personio.de` / `.com`** — the exact
domain §2 says the current clause misses. Fix §2 and most of what ai-jobs.net
would have contributed is reached directly, at the source, with the employer's
own URL. That is independent confirmation of §2 from a different direction: the
German Personio long tail is demonstrably out there and demonstrably unreachable
by `site:personio.com`.

### Hacker News: datable, but not addressable by `site:`

`news.ycombinator.com/jobs` is real and current, and each post carries a precise
machine-readable timestamp:

```
<span class="age" title="2026-07-25T12:00:04 1784980804">
```

That is a better freshness signal than most ATS pages give. The problem is
addressing: an HN job post is `item?id=49046858` — the same URL space as every
story and comment on the site. There is no path segment to key a `site:` clause
on, so `site:news.ycombinator.com` buys mostly non-job noise. Two consequences:

- Not recommended as a `site:` source for briansjobsearch.com.
- Worth a **dedicated non-search fetcher** in the MCP instead. `/jobs` is one
  page, server-rendered, and self-dating — no search backend needed, and no
  stored job list, so it stays within the project's stateless design.

`hnhiring.com` (the parsed "Who is hiring?" mirror) does not help: its sitemap is
one URL _per month_, not per job — `hnhiring.com/august-2026` — so a hit tells
you the month had a thread, not that a specific job is fresh.

### Rejected, with reasons

| Source                                                                       | Why not                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **remotive.com**                                                             | `robots.txt` disallows `/jobs/*`, `/remote-job/detail/*` and `/job/detail/*` — the posting pages are explicitly uncrawlable. A `site:` clause cannot match what Google is told not to index. |
| **weworkremotely.com**                                                       | Sitemap sits behind a Cloudflare interstitial; per-job indexing not confirmable. Re-check before adding.                                                                                     |
| **startup.jobs**                                                             | Sitemap URL in `robots.txt` (`cdn.startup.jobs/.../sitemap.xml.gz`) returns empty.                                                                                                           |
| **himalayas.app**                                                            | `robots.txt` permits postings, but `/sitemap.xml` 404s and the site 403s non-browser clients; URL shape unconfirmed.                                                                         |
| **welcometothejungle.com**, **remoterocketship.com**, **cryptojobslist.com** | CloudFront/edge 403 to every non-browser request; indexability not verifiable without driving a real browser.                                                                                |

### What was not measured here

- Indexed _volume_ per domain. Reachability and crawl permission were confirmed;
  how many postings Google actually holds for each was not sampled — that needs a
  real browser session against Google, not a fetch.
- Overlap with the existing 43 sources. Government and UK-academic postings are
  unlikely to duplicate ATS hits, but this was not quantified.
- Whether these domains survive the site's `qdr:` recency filter as well as ATS
  domains do (§5 applies to them too — `qdr:d` is a crawl date).

---

## 9. What a real autofill capture shows

Sections 1–2 were derived from a static companies dataset. This section uses a
different and better kind of evidence: `ats-capture-2026-08-24.json`, 500 records
logged by the autofill extension on pages actually visited and filled — 44
distinct hosts, real application forms, no sampling frame chosen in advance.

Diffing those hosts against the 43 sources in `src/core/sources.ts`:

### 9.1 A second source aimed at a dead domain

The registry has `site:dover.io`. That domain no longer serves content:

```
https://dover.io  →  301  →  https://www.dover.com/
```

The captured Dover application was at `app.dover.com/apply/deed/{uuid}`, and
`app.dover.com/robots.txt` does not disallow `/apply/`. So this is §2's bug a
second time: a clause that looks correct, pointed at a registrable domain that
holds none of the postings.

Suggested: `site:app.dover.com/apply/` (replacing `site:dover.io`).

### 9.2 Recruitee has a white-label domain the clause misses

Captured: `careers.tellent.com/o/senior-quality-engineer-tellent-intelligence-ai`.

The `/o/{slug}` path is Recruitee's URL shape, and the page body carries 110
references to Recruitee. Tellent is Recruitee's parent, and `careers.tellent.com`
is fully crawlable with a declared sitemap. `site:recruitee.com` does not reach
it.

Suggested: add `site:careers.tellent.com` to the Recruitee source's domains.

### 9.3 Two §1 recommendations confirmed by real traffic

`join.com` and `imagine360.isolvedhire.com` both appear in the capture as pages
the extension actually filled. Those were dataset inferences in §1; they are now
observed applications. The §1 caveat that their _indexed volume_ was never
sampled still stands, but their existence and form-bearing posting pages do not
need qualifying any more.

### 9.4 Embedded ATS boards — checked, and _not_ a gap

An earlier draft of this section claimed these postings were unreachable by the
existing clauses because they are served from the employer's own domain. That was
wrong. They are embeds: the canonical posting still lives on the ATS domain, with
the same id, and `site:` reaches it.

Verified by resolving each captured company URL back to its ATS:

| Captured company URL                                         | Canonical ATS URL                                 | Status                                                            |
| ------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------- |
| `vercel.com/careers/marketing-operations-manager-6144467004` | `job-boards.greenhouse.io/vercel/jobs/6144467004` | **200** — same id, title "Marketing Operations Manager at Vercel" |
| `www.assured.com/careers`                                    | `jobs.ashbyhq.com/assured`                        | **200**                                                           |
| `www.aplaceformom.com/about/careers`                         | `jobs.ashbyhq.com/a-place-for-mom`                | **200**                                                           |
| `ontracsolutions.net/careers/apply`                          | `ontrac-solutions-llc.breezy.hr`                  | **200**                                                           |

Vercel's own page even carries the Greenhouse URL inline
(`greenhouse.io/vercel/jobs/6144467004`), which is what an embed looks like from
the outside.

So `site:greenhouse.io`, `site:ashbyhq.com` and `site:breezy.hr` already cover
these employers. The lesson is about method, not coverage: **a vendor fingerprint
in a page body identifies the ATS, it does not prove where the posting is
indexed.** Resolving the id back to the ATS domain is the check that settles it,
and it is the check the earlier draft skipped.

This also means the capture's company-domain hosts are mostly _not_ evidence of
missing sources — they are evidence of where this person happened to click. The
findings that survive from the capture are §9.1 (dover), §9.2 (tellent) and §9.3
(join / isolvedhire confirmed).

### 9.5 Method note

Capture hosts were classified by fetching each page and counting ATS vendor
strings in the served HTML. Seven company careers pages returned no fingerprint
(`surt.com`, `studiolabs.com`, `llamaindex.ai`, `journoo.com`, `outcomelogix.com`,
`teneo.com`, `kake.co`) — these load their board over JavaScript or run a custom
form, and identifying them would need a real browser session rather than a fetch.
They are unclassified, not first-party — and per §9.4, a fingerprint alone would
not have told us anything about coverage anyway.

The capture is also not a sample of the job market — it is a sample of _one
person's applications over one period_, and 305 of its 500 records are non-job
pages (`login.app.carta.com`, `status.claude.com`) that the extension logged
incidentally. It is strong evidence that a host exists and bears a real form, and
no evidence at all about relative volume.

---

## 10. Measured against Google, in a real browser

Everything above this section was reasoned from `robots.txt`, sitemaps and page
fetches. That is a weak proxy for the only question that matters — _what does
Google actually hold?_ — and §9.4 shows how it misleads. These are counts read
from Google's own `#result-stats` in a real Chrome session, 2026-08-24.

| Query                         |     Indexed | Reading                                                  |
| ----------------------------- | ----------: | -------------------------------------------------------- |
| `site:jobs.nvoids.com`        |  **95,600** | per-posting `job_details.jsp?id=…&uid=…` **are** indexed |
| `site:jobs.nvoids.com qa`     |  **10,300** |                                                          |
| `site:wellfound.com`          | **453,000** | `/jobs` alone: 34,400                                    |
| `site:workatastartup.com`     |   **9,690** | includes `/jobs/{id}` and `/companies/{slug}`            |
| `site:app.dover.com/apply/`   |   **9,300** | real per-company apply URLs — §9.1 confirmed             |
| `site:recruitee.com/o/`       |  **31,100** |                                                          |
| `site:careers.tellent.com/o/` |      **23** | §9.2 is real but marginal                                |

### 10.1 Two claims in this document were wrong

**Wellfound and Work at a Startup are indexed fine.** An earlier draft suspected
both of thin indexing — Wellfound because it served a bot-mitigation page with
`noindex` in the markup, WaaS because its board is a client-side React shell with
no server-rendered job content. Both inferences were wrong: 453,000 and 9,690
pages respectively. What a fetch receives says nothing about what Googlebot
receives. This is §9.4's lesson a second time.

**The Tellent addition (§9.2) is marginal.** 23 indexed postings against
Recruitee's 31,100 — about 0.07%. The clause is correct and costs one `OR`, so it
stays, but it was oversold as a coverage gap.

### 10.2 nvoids is reachable, and still an aggregator

§8's rejection of nvoids rested partly on a guess that `job_details.jsp?…&uid=…`
would not be indexed. It is: 95,600 pages, 10,300 for QA. So the clause works.

What does not change is what the postings are. Across 27 QA detail pages fetched
in full:

|                            |            |
| -------------------------- | ---------: |
| Name an end client         | **0 (0%)** |
| State an hourly rate       |    4 (14%) |
| Mention C2C / W2 / 1099    |    3 (11%) |
| Distinct staffing agencies |         15 |

A search for `qa` returned 100 rows: 32 QA-relevant (≈21 genuine single-role
reqs), 68 not, and only 74 unique titles — 26 rows were duplicates.

Two consequences:

- It is registered `aggregator: true`, so it always loses to a first-party ATS.
- **Cross-referencing a listing back to the employer's ATS is not possible from
  these pages.** Not one names the end client; the agency withholds it by design.
  Title + location + rate could support a _fuzzy_ match, but that would attribute
  a job to a company by inference, which is the kind of guess this project
  refuses elsewhere.

Two operational notes for anyone reading nvoids directly: the listing table's
`Time` column throws a JSP exception unless the request sends `Accept-Language`,
and that timestamp is an **ingest** time, not the employer's posting time — 100
front-page rows spanned ten minutes, ~10 per minute. It is §5's crawl-date
problem in a new costume.
