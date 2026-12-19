# The Brian's Job Search methodology

Everything this server does is derived from two sources, fetched live rather
than recalled:

- `https://briansjobsearch.com` — the search construction itself, read out of
  the page's own `sites` map and per-source query builders.
- `https://briansjobsearch.com/llms.txt` — the authoritative statement of what
  the site is for, written for AI consumption. Last updated June 9, 2026.

## The core idea

BJS is not a job database. In its own words, _"jobs are sourced directly from
applicant tracking systems like Greenhouse, Lever, Ashby, and Workday. Results
link straight to the posting on the company's own careers site, which is where
candidates should apply anyway."_

The mechanism is a **fan-out of targeted search-engine queries**. One job title
becomes one query per ATS platform, each scoped with a `site:` operator and a
past-24-hours recency filter. The site renders those as links; the user clicks
through them.

## Why freshness is the whole point

From `llms.txt`: postings reach LinkedIn either through a paid Apply Connect
integration (near real time) or, far more commonly, through scheduled XML feed
scrapes — **a delay of roughly 6 to 72 hours**, a pattern documented across
about 25 ATS platforms. A job marked "1 hour ago" on LinkedIn may have been live
on the company's ATS for one to three days.

So a 24-hour window against the ATS itself surfaces jobs _before_ the aggregators
have them, when few people have applied. That is why `freshness_hours` defaults
to 24 and why the tool exists at all.

## How a query is built

Transcribed from the site's per-source builders. For a title _T_ and source _S_:

```
"T" <S's site: clause> [remote] [location term] [source-specific operators]
```

- **The title is quoted verbatim.** `"Product Manager"`, not `Product Manager`.
- **The `site:` clause** is the platform's domain, e.g. `site:greenhouse.io`.
  Several sources fan out to more than one domain in a single clause:
  `(site:workforcenow.adp.com OR site:myjobs.adp.com)` for ADP,
  `(site:rippling.com OR site:rippling-ats.com)` for Rippling, and a nineteen-domain
  clause for the "Other ATS's" bucket.
- **The literal word `remote`** is appended unless the user excludes remote work.
- **The location** is appended as a plain term, not an operator.
- **Source-specific operators**: Lever queries carry `-jobgether` to strip a
  known reposter.
- **Recency** is the search engine's own filter — Google `tbs=qdr:d`,
  DuckDuckGo `df=d`, Bing `filters=ex1:"ez1"` — not a query term.

Beyond the named platforms, BJS also sweeps generic career-page URL shapes:
`(site:careers.* OR site:*/careers/* OR site:*/career/*)` and
`(site:*/employment/* OR site:*/vacancies/* OR site:*/opportunities/* OR
site:*/openings/* OR site:*/join-us/* OR site:*/work-with-us/*)`.

`src/core/sources.ts` is a direct transcription of that registry;
`src/core/queries.ts` reproduces the assembly rule above.

## What counts as a real, applyable posting

BJS's stated standard is that results _"link straight to the posting on the
company's own careers site, which is where candidates should apply anyway."_
This server holds itself to that:

1. **First-party over repost.** When the same job is reachable through a
   company's ATS page and through an aggregator, the ATS page wins
   (`src/core/dedupe.ts`). Aggregators are opt-in, never searched by default.
2. **Deep links only.** A board root (`jobs.ashbyhq.com/acme`) is not a posting;
   a URL needs a posting-level path or a posting id in its query string.
3. **Still open.** Every returned `apply_url` is fetched and checked before it
   is returned — 404/410, a redirect back to the board root, and the standard
   closure notices ("no longer accepting applications", "this position has been
   filled") all disqualify it. A returned job that 404s is worse than a job we
   never returned.

## How freshness is decided

The search engine's recency filter is a coarse first pass. The timestamp we
report is established afterwards, and its trustworthiness is stated rather than
assumed:

| Confidence | Where the timestamp came from                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `high`     | The ATS's own public API: Greenhouse `first_published`, Lever `createdAt`, Ashby `publishedAt`.                   |
| `medium`   | A `datePosted` in the page's schema.org `JobPosting` markup. Many ATS templates emit a crawl or update date here. |
| `low`      | No timestamp we were willing to trust. `posted_at` is `null`.                                                     |

A posting with no trustworthy timestamp is **neither silently dropped nor
silently presented as fresh** — it comes back with `posted_at: null`,
`freshness_confidence: "low"`, and a warning on the run, so the caller decides.
A timestamp in the future is treated as a broken feed, not a fresh posting.

## Who runs the searches

Because the methodology _is_ the product, there are two honest ways to execute
it, and this server exposes both.

**Delegated (`plan_search` then `verify_jobs`).** The server returns the
queries and, when asked with `full_sweep: true`, starts an exhaustive catalog sweep
in the background (`sweep_id` → poll `sweep_results`). The host AI runs the web searches with its
own search tool and hands the URLs back for verification. This is closest to what
BJS itself does — generate the searches, let someone else execute them — and it
is the more reliable path, since a host's search tool is not fighting a rate
limiter.

The split is not merely a workaround. Search results cannot answer the two
questions this methodology actually turns on: _when was this published_ and _is
it still open_. Both are settled by going to the ATS, which is what
`verify_jobs` does — and it is why an authoritative `first_published` is
preferred over any engine's "past 24 hours" recency filter.

**Direct (`find_jobs`).** The server executes the searches itself, through a
pluggable `SearchProvider`. The backend that matters is a **real local Chrome
driven over the DevTools Protocol**: a browser gets the real SERP, which means
Google is usable, and Google is the engine this methodology is tuned for — every
`site:` clause and `tbs=qdr:` recency filter on briansjobsearch.com is written
for it. Fetching an engine's HTML endpoint directly, by contrast, is recognisably
automated traffic and gets challenged within a few dozen queries.

The in-page extractor is adapted from `search-parser.js` in the Brian's Job
Search Chrome extension, which already solved this problem for the site's own
result-count badges and had been hardened against consent pages, CAPTCHA
interstitials, Google's `/url?q=` redirect wrappers, and — most importantly —
against letting a markup change read as "no results".

Both share the same registry, query construction, enrichment rules, and freshness
policy. They differ only in who issues the HTTP request.

## Working around what search cannot do

Search engines rank by relevance, and relevance rewards the inbound links and
engagement that a posting only accumulates with age. Measured across ten query
strategies and thirty-odd verified postings, **not one result was under 24 hours
old**, and a four-and-a-half-year-old posting still ranked. Recency wording makes
it worse, not better: the literal phrase "posted in the past 24 hours" moved the
median result age from 23 days to 1143.

Nor are the engines' own dates reliable. Three postings that a date-filtered
Google search labelled 9, 20 and 23 hours old were, by their ATS timestamps,
264, 410 and 34 hours old. Those labels describe a crawl, not a publication.

What survives is this: search reliably finds the _company_, even when it cannot
surface the _posting_. Greenhouse, Lever and Ashby each publish an entire board
in one request, with an authoritative publish timestamp on every job. So one
stale hit is enough to read everything that employer posted today — `expand_boards`
turns a 320-day-old search result into a job published an hour ago, and stores
nothing to do it.

## Coverage, and how it is measured

Because BJS generates searches rather than serving a result set, the ground
truth for any query is _the union of results behind every link BJS would render
for it_. `npm run validate` rebuilds those queries verbatim
(`src/validate/bjsOracle.ts`), runs this server's pipeline over the same query,
and reports recall, extras, dead-link rate, and freshness accuracy. When recall
is low the report names the missed jobs and the ATS each came from, which points
straight at the query pattern or source that needs fixing.
