# Improving briansjobsearch.com

Findings from building the MCP server against the site's methodology. Everything
here was measured, not assumed; where something was not measured, it says so.

---

## 1. The finding that matters most

**Google's "posted X hours ago" is a crawl date, not a publication date.**

Three postings that a date-filtered Google search labelled as fresh, checked
against the ATS's own timestamp:

| Google said | ATS actually says | Error |
| --- | --- | --- |
| Wellhub — 23 hours | **34 hours** | 1.5× |
| Power Digital — 20 hours | **410 hours** (17 days) | **20×** |
| Harvey — 9 hours | **264 hours** (11 days) | **29×** |

Two of three were wrong by more than an order of magnitude.

`&tbs=qdr:d` restricts to pages Google *indexed* in the last day. A page gets
re-crawled when anything about it changes — or on Google's own schedule — so a
months-old posting re-enters the "past 24 hours" set without the job being new.

This does not make the site wrong to use `qdr:d`. It is still the best freshness
signal obtainable from a search engine, and still beats LinkedIn's documented
6–72 hour feed lag. But the promise on the tin — *"postings from the last 24
hours"* — is not quite what the filter delivers, and a competitor could say so.

**What to do about it:** the ATS timestamp is free to fetch and authoritative.
See §3.

---

## 2. Where the site is strongest, and it is worth defending

The `site:`-per-ATS fan-out is genuinely good, and hard to replicate without
knowing which forty platforms to target. Two measurements support that:

- **A wider sweep found 6,558 new jobs per day** across 109,313 companies
  (openjobdata's figure, independently consistent with our own sweeps). The
  fan-out is aimed at the right places.
- **Relevance ranking is actively hostile to freshness.** Across ten query
  strategies and ~38 verified postings, **not one result was under 24 hours
  old**, and a 4.5-year-old posting still ranked. Adding recency words made it
  *worse*: the literal phrase "posted in the past 24 hours" moved the median
  result age from 23 days to **1,143 days**, because a rare phrase selects for
  the oldest, highest-authority pages.

The recency filter is not a feature of the site. It is the entire product.

---

## 3. ATS platforms with public APIs — free, exact dates

Thirteen platforms hand over an entire job board in one request, with an
authoritative publish timestamp on every posting. No scraping, no CAPTCHA, no
API key. Together these cover **~49,100 of 109,313 companies (45%)**.

| Platform | Companies | How | Date field |
| --- | ---: | --- | --- |
| join | 16,692 | `__NEXT_DATA__` in the page | `createdAt` |
| adp | 10,517 | public career-centre API | `postDate` |
| paylocity | 6,810 | JSON embedded in the listing page | `PublishedDate` |
| personio | 5,461 | XML feed per board | `createdAt` |
| smartrecruiters | 5,137 | public board API | `releasedDate` |
| greenhouse | 4,513 | public board API | `first_published` |
| workday | 4,454 | POST board API | *"Posted 2 Days Ago"* (day only) |
| ultipro | 3,214 | POST board view | `PostedDate` |
| breezy | 2,518 | public board API | `published_date` **+ salary** |
| ashby | 2,477 | public board API | `publishedAt` |
| lever | 1,954 | public board API | `createdAt` |
| rippling | 1,469 | board API + one page fetch | `createdOn` |
| jobvite | 545 | JSON-LD per posting | `datePosted` |

**Concrete idea:** for these platforms the site could show a *real* posted time
next to each result — "3 hours ago", verified — instead of relying on Google's
crawl date. That is a claim no competitor scraping search results can make.

### Platforms investigated and rejected

Do not repeat this work. Each was probed with a headless browser capturing
network traffic.

| Platform | Companies | Why not |
| --- | ---: | --- |
| bamboohr | 8,326 | Board listing has no dates. Detail pages carry JSON-LD `datePosted` — but only after JavaScript runs. |
| paycom | 6,467 | Usable API, and its JWT is in the page HTML so no browser is needed — but `postedOn` is **empty on every posting, across every company tried**. |
| zoho | 4,250 | `Posted on 09/23/2024` renders client-side only. |
| isolved | 3,160 | `Posted: Oct 09, 2025` renders client-side only. |
| applicantpro | 2,422 | No date found on listing or detail. |
| gohire | 1,998 | Returns 0 bytes to a non-browser client. |
| betterteam | 3,471 | 403 to non-browser clients. |

**The remaining ~55% is blocked by missing or JavaScript-only dates, not by
missing APIs.** Reaching it needs a browser per company page, which does not
scale to enumeration. That is the honest ceiling.

---

## 4. Ways to amplify the search

Ordered by effort-to-value, and marked by whether they were tested.

### 4a. Expand a search hit into the whole board — **tested, works**

Search cannot rank a job posted an hour ago, but it reliably surfaces the
*company*. Given one hit, the board API returns everything that employer posted
today.

Measured: six search hits aged **11 to 320 days** expanded to 844 postings and
yielded one published **0.9 hours** earlier, which no search returned. Fresh
postings are roughly **1 in 800** of a board — statistically invisible in a
top-10 ranking, which is exactly why ranking never shows them.

### 4b. Use `allowed_domains` rather than `site:` — **tested, ~2× yield**

Where a search tool takes a domain-filter parameter, it beats putting `site:` in
the query text: enforced before ranking rather than matched as text. Measured on
the same role and site: **10 usable results vs 5**, no off-domain noise, and a
worst-case result age of 142 days against 1,664.

### 4c. Ask the search to report `page_age` — **tested, useful as a reject signal**

The underlying search API returns a `page_age` per result that most tool wrappers
discard. Appending *"for each result, report its page_age"* to a query gets ages
back for most results.

It **understates** age (it is a crawl date): "3 days" was really 11, "48 days"
really 73. So it is useless for accepting a job as fresh — but decisive for
rejecting: every result reported older than ~130 days turned out to be dead.
Cheap pre-filter before spending a fetch.

### 4d. Weekday awareness — **measured, currently a UX trap**

Posting volume collapses at weekends:

```
Mon 3,650 · Tue 3,130 · Wed 3,250 · Thu 3,053 · Fri 3,123
Sat   273 · Sun   207
```

**~12× fewer.** A user searching Sunday night on a 24-hour filter sees almost
nothing and concludes the tool is broken. Two cheap fixes:

1. Default the window to 72 hours at weekends, or
2. Show the count per window *before* the click — "Past 24 Hours (0) · Past 72
   Hours (14)" — so an empty window is visibly empty rather than a wasted click.

### 4e. Exclude reposters properly — **tested, currently leaking**

The site appends `-jobgether` to its Lever query, but **negative operators are
frequently ignored**: a search for `-"new grad"` returned eight New Grad
postings out of eight. In a live Playwright/SDET search, **23 of 23** results
inside the window were Jobgether reposts until they were filtered *after*
retrieval. Exclusions have to be enforced on results, not trusted to the query.

### 4f. Search operators that do not work — **tested, negative results**

Saves time to know: `after:2026-08-22` matched "2026" in job titles (surfacing
New Grad and internship postings). `inurl:jobs/87` was ignored entirely.
Injecting the current year is inert for job postings. None of these help.

### 4g. Content as a recency proxy — **tested, works but bounded**

Constraining on a term that could not exist in an old posting is a genuine time
filter. `"Model Context Protocol"` moved the median result age from **594 days
to 19** and cut the dead rate from 43% to 14%. But its resolution is bounded by
the term's own age, so it works for "jobs in a new field" and not for "jobs
posted today".

---

## 5. Verification is the strongest available differentiator

Every aggregator has the same complaint: dead links. This is measurable and the
numbers are bad.

- **23.8%** of postings surfaced by the site's own searches were **already dead**
  when fetched (5 of 21).
- In another sample, **50%** were dead — including a posting that had been open
  **4.5 years**.
- Checking is cheap: one HTTP request, and closure is unambiguous (404, a
  redirect to the board root, or a "no longer accepting applications" notice).

**Concrete idea:** verify links at click time or in a nightly pass and mark or
drop the dead ones. *"Every job checked live"* is a claim users feel immediately,
and no search-results competitor can make it.

---

## 6. Salary is available more often than it is shown

Salary can be extracted from **17 of 37** real postings (46%) — Ashby exposes a
structured compensation field; the others state it in the description.

A caution worth carrying: naive extraction is dangerous. Three postings in that
sample mentioned `$10M Series A`, `$42 billion in consumer credit` and
`$30M Series A` — a loose pattern would have printed a funding round as the
salary. The extension's `matchlib` already has a conservative extractor
(multi-currency, `k` notation, per-hour rates, a minimum-magnitude guard) that
handles this correctly and could be reused directly.

---

## 7. Economics — why the server must not run the searches

At the site's traffic (**70,215 pageviews / 30 days**, from Simple Analytics),
paying an API to execute the fan-out does not work:

| If… | searches/mo | API queries | cost/mo | vs $500 sponsor |
| --- | ---: | ---: | ---: | ---: |
| every pageview is a search | 70,215 | 2,668,170 | **$13,336** | 26.7× |
| 1 in 5 is a search | 14,043 | 533,634 | **$2,663** | 5.3× |
| 1 in 20 is a search | 3,511 | 133,408 | **$662** | 1.3× |

At ~$5 per 1,000 queries and 38 queries per search, that is **$0.19 per search** —
revenue covers about **one day** of traffic. Even the deliberately pessimistic
row loses money.

The site's current design is the correct one: generate the searches, let the
user's browser execute them, pay nothing. Any future "we run the search for you"
feature has to be either a paid tier or backed by free board APIs (§3).

---

## 8. Suggested priority

1. **Show verified posted times and drop dead links** for the thirteen
   API-backed platforms (§3, §5). Highest credibility gain per unit of work, and
   directly answers the one thing Google gets wrong.
2. **Fix the weekend trap** (§4d) — show per-window counts, or widen the default
   at weekends. Small change, removes a "this is broken" impression.
3. **Enforce exclusions on results** rather than in the query (§4e).
4. **Surface salary where stated** (§6), reusing the extension's extractor.
5. **Board expansion from a search hit** (§4a) as a "more from this company"
   affordance — the only tested route to genuinely hours-old postings.

---

## What was not measured

- Recall against the site's own results was never cleanly measured; discovery
  kept getting rate-limited before a full sweep completed.
- The 45% coverage figure counts *companies in the dataset*, not job volume.
- Salary extraction was measured on 37 postings — indicative, not definitive.
- The rejected-platform list reflects one sample company each. A different
  employer on the same platform might expose dates the sampled one does not.
