# Improving briansjobsearch.com

Scoped to what the site *is*: a generator of `site:`-targeted Google searches with
a recency filter. Everything below either adds a source to that boolean search or
fixes one that is aimed at the wrong domain. Measured, not assumed.

---

## 1. Six ATS platforms the site does not search at all

Diffed the site's 43-source list against the 32 platforms in the public
[companies dataset](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket)
(109,313 companies, ATS-labelled).

| Companies | Platform | Suggested clause |
| ---: | --- | --- |
| **16,692** | join | `site:join.com` |
| **5,461** | personio | `site:jobs.personio.de` (see §2 — the current clause misses these) |
| **3,471** | betterteam | `site:betterteam.com` |
| **3,160** | isolved | `site:isolvedhire.com` |
| **1,998** | gohire | `site:jobs.gohire.io` |
| 143 | recooty | `site:careerspage.io` |
| **30,925** | | **28.3% of the dataset** |

**join.com is the single biggest gap** — larger than Greenhouse (4,513), Lever
(1,954) and Ashby (2,477) *combined* in that dataset. Verified indexed:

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

| Operator | Result |
| --- | --- |
| `after:2026-08-22` | Not honoured. Matches "2026" as a string in job titles, surfacing New Grad and internship postings. |
| `inurl:jobs/87` | Ignored entirely. |
| Current year in the query | Inert for job postings — the only postings containing a year are graduate and internship roles. |
| `"posted in the past 24 hours"` | **Actively harmful.** Median result age moved from 23 days to **1,143 days**: a rare literal phrase selects for the oldest, highest-authority pages. |

`&tbs=qdr:` remains the only working recency control. The site already uses it.

---

## 5. `qdr:d` is a crawl date, not a posting date

Three postings a date-filtered Google search labelled as fresh, checked against
the ATS's own timestamp:

| Google said | ATS says | Error |
| --- | --- | --- |
| Wellhub — 23 hours | **34 hours** | 1.5× |
| Power Digital — 20 hours | **410 hours** (17 days) | **20×** |
| Harvey — 9 hours | **264 hours** (11 days) | **29×** |

`qdr:d` restricts to pages *indexed* in the last day. A months-old posting
re-enters that set whenever Google re-crawls it.

This is not a reason to stop using it — it is still the best recency signal a
search engine offers, and still beats LinkedIn's documented 6–72 hour feed lag.
But *"postings from the last 24 hours"* is not literally what the filter returns,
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

- Whether each new domain's *Google-indexed* posting count is proportional to its
  company count in the dataset. Indexing was confirmed for join.com and
  jobs.personio.de; betterteam, isolvedhire, gohire and careerspage were
  identified from the dataset but their indexed volume was not sampled.
- Overlap between the six new sources and existing ones.
- The dataset's own completeness — it may miss ATS platforms entirely, so this is
  a lower bound on what is missing, not an exhaustive list.
