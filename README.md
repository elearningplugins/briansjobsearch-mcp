# briansjobsearch-mcp

An MCP server that finds **fresh, still-live job postings straight from company
applicant tracking systems** — Greenhouse, Lever, Ashby, Workday, iCIMS and
about forty more — using the [Brian's Job Search](https://briansjobsearch.com)
methodology.

Paste your resume into your AI assistant and say *"find jobs posted in the last
24 hours that are relevant to me."* You get back a short ranked list of real
postings with copy-paste apply links that have been checked to still resolve.

**Why 24 hours matters.** Most postings reach LinkedIn and Indeed through
scheduled feed scrapes, a delay of roughly 6 to 72 hours. Searching the ATS
directly means applying while few other people have seen the job. See
[METHODOLOGY.md](METHODOLOGY.md).

> v1 is a prototype. It is local, stateless, and stores nothing. Read
> [Limitations](#limitations) before relying on it.

## The one constraint that shapes everything

This is deliberately **stateless**: no company list, no board tokens, no job
database, no crawl state. That is what has kept briansjobsearch.com running
since 2023 with almost no upkeep, and it is not up for negotiation — a list of
companies is a maintenance burden that turns a search tool into a data
aggregator.

One thing follows from it, and it decides every other choice here: **freshness
cannot come from anything we store, so it has to come from the search backend
itself.** BJS gets it from Google's `&tbs=qdr:d`. Any backend used here needs an
equivalent:

| Backend | Recency filter | Usable |
| --- | --- | --- |
| Brave Search API | `freshness=pd` — rolling 24h | **yes** |
| Self-hosted SearXNG | `time_range=day` | **yes** |
| Google via browser / Serper | `tbs=qdr:d` | yes |
| A host AI's built-in web search | usually none | **no** — see below |

A search tool without a date filter cannot do this job however good it is
otherwise, and `npm run bench` measures exactly that. Four strategies, 29
results, ages taken from authoritative ATS timestamps:

| Strategy | fresh <24h | dead | median age | oldest |
| --- | --- | --- | --- | --- |
| recency words in the query | **0 (0%)** | 38% | 12.1d | **1664d** |
| narrow, low-competition title | **0 (0%)** | 50% | 41.0d | 319.9d |
| plain BJS greenhouse query | **0 (0%)** | 50% | 21.4d | 30.3d |
| plain BJS lever query | **0 (0%)** | 80% | 6.3d | 6.3d |

**Nothing under 24 hours, from any of them**, and a 4.5-year-old posting still
ranking. Relevance ranking rewards the links and engagement that only time
accumulates, so age is *anti-correlated* with rank — the opposite of what a job
seeker needs. No query rewriting fixes that; only a real recency filter does.
(The `after:` text operator is not honoured either — it matches "2026" as a
string in job titles.)

Asking *explicitly* is worse than not asking. Holding role and site scope
constant and varying only the wording:

| Query | fresh <24h | median age | oldest |
| --- | --- | --- | --- |
| `… "posted in the past 24 hours"` | **0 (0%)** | **1143d** | 1664d |
| `…` (same query, phrase removed) | **0 (0%)** | 23d | 219d |

The phrase made results *49x older*, because it is not a filter — it is an extra
relevance constraint, and only pages with enough accumulated text and authority
match a rare literal string. Those are the oldest pages on the site. A posting
page never contains that sentence anyway; it carries `datePosted` in JSON-LD.

Tellingly, the snippets themselves said things like *"posted 3 days ago"* — the
index holds the freshness data, it just exposes no way to filter on it. That is
why `verify_jobs` reads the ATS timestamp directly instead.

Run `npm run bench strategies.json` to test any new idea the same way rather
than arguing about it.

## Two ways to run it

BJS's value is knowing **which searches to run**, not holding a job database.
That leaves two ways to get from a role to a list of jobs, and this server
supports both.

| | `plan_search` + `expand_boards` + `verify_jobs` — delegated | `find_jobs` — direct |
| --- | --- | --- |
| Who searches | Your assistant, with its own web search | The server, through a configured backend |
| Reliability | High — no scraping, no CAPTCHAs | Good with a backend; poor when it falls back to scraping |
| Cost | None | Depends on the backend; a Serper key is ~$0.30/1k searches |
| Returns | The queries, then verified `Job` objects | Finished, verified `Job` objects |
| Board expansion | you call `expand_boards` | done for you, unless `expand_boards: false` |

The delegated pair splits the work where each side is strong. Your assistant
already has a web search that never meets a CAPTCHA, so it does the searching.
It cannot read Greenhouse's `first_published`, expand a whole board from one
stale hit, or tell whether a posting has been filled — so `expand_boards` and
`verify_jobs` do that.

### The full delegated pipeline

```
plan_search -> board_discovery sweeps -> precise searches -> expand_boards -> verify_jobs -> render_report
```

`find_jobs` performs all of this internally — it expands boards on its own, so a
direct run is not the degraded one. The delegated route exists because your own
web search beats a scraper, not because it does more.

`plan_search` returns two lists of queries, and they answer different questions.
`board_discovery` is one deliberately broad sweep per platform — `qa remote`
rather than `"Senior QA Engineer"` — whose job is revealing **which companies**
are hiring. It covers every non-aggregator platform, with the board-publishing
three first, since one hit on Greenhouse is worth an entire board while a hit on
Workday is worth exactly one posting. Judge them by how many distinct boards
they turn up; a stale, off-title hit is a complete success, because it names a
board and that is all `expand_boards` needs.

This matters because an exact phrase can only ever find boards whose posting
titles contain that phrase. `"Software Engineer in Test"` does not match Keeper
Security's *Software **Development** Engineer in Test*, and no QA phrase matches
Sauce Labs' *Playwright Specialist Sales Engineer*. Measured on one run, two
bare sweeps surfaced **eight Greenhouse boards that five precise QA queries
missed**, carrying jobs the precise queries never saw.

There is no way to enumerate boards directly — Greenhouse serves a per-board API
but publishes no index of boards, and BJS deliberately stores no company list
(`expandBoards` rediscovers tokens from URLs on every run). Broad sweeps are the
cheapest available substitute for an index.

**`expand_boards` is the step it is tempting to skip, and the one that costs the
most to skip.** Search engines rank on accumulated links, so a job posted today
is effectively invisible to them — while the company that posted it ranks fine.
`expand_boards` turns that stale hit into the company's entire board, read from
the ATS with authoritative timestamps.

Skipping it fails *silently*: you still get jobs, the run still looks like it
worked, and everything published in the last day or two is simply absent. In one
real run a five-title QA search across Greenhouse, Lever and Ashby returned six
live jobs and missed a posting that had gone up four hours earlier at Sauce Labs
— a company whose board holds seven postings total. Adding `expand_boards` over
the same result URLs read 52 boards and 1,821 postings in 3.7 seconds and found
it immediately, along with four others.

The other half of what gets missed is **too narrow a role list**. Employers name
the same job many ways, and searching only the phrase the user said loses the
rest. `plan_search` returns `suggested_adjacent_roles`; search those too.
`expand_boards` widens automatically, since matching more titles against
postings already in memory costs nothing.

That division matters more than it sounds. Search engines serve dead postings
routinely: of five Greenhouse links returned for a real query, **two had already
been taken down** — both redirecting to an `?error=true` board root. A search
result alone cannot tell you that.

If your assistant has no web search of its own, an official search MCP composes
neatly with `plan_search`: install one alongside this server and the assistant
uses ours for *which* searches to run and theirs to run them. Brave, Exa,
Tavily and Firecrawl all ship official MCP servers with free tiers.

**`plan_search` + `verify_jobs` only pays off if your assistant's search has a
date filter.** Without one it will return stale postings and `verify_jobs` will
correctly reject most of them, leaving you very little. With one, it is the best
option here. If your assistant cannot filter by date, use `find_jobs` with a
Brave key instead.

**Prefer `plan_search` + `verify_jobs` when your assistant can search the web
with a recency filter** — which Claude,
ChatGPT, and most agent hosts can. The server hands over the exact ATS-targeted
queries and the rules for turning results into real applyable jobs; the
assistant runs them with a search tool that is not rate-limited.

`find_jobs` is for hosts with no web search of their own, or when you want the
whole pipeline done server-side. It needs one of the [search
backends](#search-backends) configured.

## Search backends

`find_jobs` picks a discovery backend automatically, best first.

**1. The official [Brave Search API](https://api-dashboard.search.brave.com) —
set `BRAVE_API_KEY` and stop thinking about this.** It is the only backend that
fits the methodology without a fight:

- `site:` operators are first-class, so every BJS query works verbatim
- `freshness=pd` is a real **rolling** 24-hour window, not a calendar day
- Brave runs its own index, so it is not the Google traffic that gets challenged
- the free tier is **2,000 queries a month** at 1/sec — a full 40-source
  validation sweep is under 400, so the whole thing fits several times over

```bash
BRAVE_API_KEY=... bjs find --roles "Product Manager" --freshness 24
```

**2. A self-hosted [SearXNG](https://docs.searxng.org) instance — keyless, and
it meets the constraint.** It takes a real `time_range=day` filter, and fans one
query out across many engines at once, which spreads the load that gets a
single-engine scraper blocked.

```bash
docker run --rm -p 8080:8080 -v ./searxng:/etc/searxng searxng/searxng
```

**JSON output is off by default and every request will 403 until you enable it.**
In `settings.yml`, under `search:`, add `json` to `formats:` beneath `html`:

```yaml
search:
  formats:
    - html
    - json
```

Set `BJS_SEARXNG_ENDPOINT` if it is not on `:8080`, and `BJS_SEARXNG_ENGINES`
(e.g. `google,brave,duckduckgo`) to narrow which engines it queries.

Two honest caveats. It is still a metasearch proxy making requests to Google and
friends from your address, so it can inherit their rate limits — though it
degrades to whichever engines still answer rather than failing outright. And it
has no `week`: a 72-hour window has to widen to `month`, which is fine, because
the ATS timestamps do the real filtering afterwards.

**3. [OpenSERP](https://github.com/karust/openserp) — keyless, when it works.** A self-hosted Go service that drives its own headless browser and
returns clean JSON:

```bash
docker run --rm -p 127.0.0.1:7000:7000 karust/openserp:latest serve
# or: go install github.com/karust/openserp@latest && openserp serve
```

No API key, and up to **100 organic results per query** rather than the ~10 a
single rendered SERP page gives — which is exactly what recall across a
40-source sweep needs. It runs in its own process, so unlike the Chrome backend
it never borrows a browser window you are working in. Point the server at it
with `BJS_OPENSERP_ENDPOINT` (it may bind `:7070` rather than `:7000`).

Its Google engine is the one worth having, and it is also the one most likely to
hit a CAPTCHA from a cookieless headless profile on a flagged IP; OpenSERP
supports proxies and non-headless mode in `config.yaml` for that. Note that its
`date` filter is a calendar-day range, so freshness filtering here is coarse —
harmless, because the authoritative ATS timestamps are what actually decide.

**4. A local Chrome over the DevTools Protocol.** Start any Chrome with a
debugging port and the server drives it:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9333 --user-data-dir=/tmp/bjs-chrome
```

A real browser gets the real SERP. It runs the page's JavaScript and carries a
normal profile, so it is not the obviously-automated traffic that HTML endpoints
challenge on sight — which means **Google works**, and Google is the engine the
BJS methodology is actually built around. This is by far the best option and it
costs nothing.

If you have the [Brian's Job Search Chrome extension repo](https://github.com/elearningplugins/briansjobsearch-chrome-extension-autofill),
its dev-session skill already scripts this:

```bash
bash tests/skills/extension-dev-session/scripts/launch.sh   # isolated CFT on :9333
```

The in-page SERP extractor (`src/providers/serpExtractor.ts`) is adapted from
that extension's `search-parser.js`, which was already hardened against consent
pages, CAPTCHA interstitials, Google's `/url?q=` redirect wrappers, and the
subtler failure of letting a markup change masquerade as "no results".

**Pacing matters more than any of this.** A 40-source sweep is several hundred
queries; fired back to back they read as exactly what they are, and the engine
starts serving challenges within a few dozen — after which nothing works for
hours. So queries are spaced (15s by default for the browser backend), the gap
is jittered so the rhythm is not metronomic, and a challenge makes the whole
sweep stand down for five minutes and then go slower still. After
`BJS_MAX_CHALLENGES` it stops rather than digging in. Going slowly is, in
wall-clock terms, faster than getting blocked.

If a search engine puts up a CAPTCHA, the server does not just fail: it raises
that tab to the front of your screen, tells you on stderr, and waits (up to
`BJS_CAPTCHA_WAIT_MS`, default 180s) for you to solve it, then carries on by
itself. Set `BJS_CAPTCHA_WAIT_MS=0` for unattended runs.

**5. [serper.dev](https://serper.dev), when `SERPER_API_KEY` is set.** A paid
Google API. Reliable, and worth it if you cannot run a browser.

**6. A paced Brave → DuckDuckGo scrape.** The last resort, and an honest one: it
works for a handful of queries and then gets challenged. Under a full 40-source
sweep most queries get blocked, and the run says so in `warnings` rather than
pretending otherwise.

Force a backend with
`BJS_SEARCH_PROVIDER=brave-api|searxng|openserp|chrome|serper|scrape`.

Note that Chrome 150 refuses `--remote-debugging-port` on your default profile
directory (a hardening change since Chrome 136), so the browser backend needs a
separate `--user-data-dir`.

Whatever the backend, a hit is discarded unless it actually lives on the ATS its
query targeted. Engines sometimes ignore a `site:` operator and answer with
something unrelated — a Bing query for `site:greenhouse.io` came back with
Spanish health news — and without that guard the junk would surface as generic
web results.

## Install

Requires Node.js 20 or newer. Runs on macOS, Linux, and Windows.

> **The repository is currently private.** The `npx github:` commands below only
> work once it is public — until then use the local build, which is what the
> maintainer runs.

### Claude Code — local build

```bash
git clone https://github.com/elearningplugins/briansjobsearch-mcp
cd briansjobsearch-mcp
npm install && npm run build
claude mcp add briansjobsearch -- node "$PWD/dist/src/mcp/index.js"
```

Add a key if you have one: `claude mcp add briansjobsearch -e BRAVE_API_KEY=... -- node "$PWD/dist/src/mcp/index.js"`.
Remove it again with `claude mcp remove briansjobsearch`.

### Claude Code — once the repo is public

```bash
claude mcp add briansjobsearch -- npx -y github:elearningplugins/briansjobsearch-mcp
```

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`%APPDATA%\Claude\claude_desktop_config.json` on Windows. Point it at your
local build (absolute path required):

```json
{
  "mcpServers": {
    "briansjobsearch": {
      "command": "node",
      "args": ["/absolute/path/to/briansjobsearch-mcp/dist/src/mcp/index.js"],
      "env": { "SERPER_API_KEY": "" }
    }
  }
}
```

Once the repo is public, `"command": "npx"` with
`"args": ["-y", "github:elearningplugins/briansjobsearch-mcp"]` works instead.

### Cursor

`.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` globally — same
shape as the Claude Desktop snippet above.

Restart the client, then ask it to list its tools. All six should appear:
`find_jobs`, `plan_search`, `verify_jobs`, `expand_boards`, `list_sources` and
`refine_search`. `plan_search` and `list_sources` need no network, so they are
the quickest check that the server is wired up correctly.

### From a clone

```bash
git clone https://github.com/elearningplugins/briansjobsearch-mcp
cd briansjobsearch-mcp
npm install && npm run build
node dist/src/mcp/index.js     # stdio server
```

## The resume workflow

This is the flow the tool is designed around:

1. **You** paste or reference your resume and ask for jobs posted in the last 24
   hours that fit.
2. **The assistant** reads the resume and derives the search intent — likely
   target titles including adjacent ones, seniority, key skills and domains, and
   your location or remote preference. The server never sees the resume.
3. **The assistant** calls `plan_search` (or `find_jobs`) with those parameters
   and `freshness_hours: 24`, runs the searches, then passes every URL through
   `expand_boards` — without which nothing posted today can appear — and
   verifies what comes back.
4. **The assistant** ranks what comes back against your resume, shows the best
   few, and calls `render_report` to leave you an HTML report you can keep.

A good prompt:

> Here's my resume. Find jobs posted in the last 24 hours that are relevant to
> me. For each one give me the title, the company, one line on why it fits, and
> the apply link on its own line so I can copy it.

Asking for the URL **on its own line** matters: a bare URL is trivial to copy,
while a markdown link hides it behind text. The tool description already asks the
model to do this, but saying so yourself makes it reliable.

## Tools

### `plan_search`

Returns the search plan without running it: one query per ATS platform, already
scoped and ordered by priority, plus the instructions for turning results into
verified jobs. Takes the same parameters as `find_jobs`.

```json
{
  "searches": [
    {
      "query": "\"Product Manager\" site:greenhouse.io remote United States",
      "source": "greenhouse",
      "label": "Greenhouse",
      "priority": 1,
      "google_url": "https://www.google.com/search?q=...&tbs=qdr:d",
      "authoritative_timestamp": true
    }
  ],
  "instructions": {
    "target_results": 25,
    "freshness_hours": 24,
    "deduplicate": true,
    "open_direct_job_pages": true,
    "ignore_aggregators": true,
    "verify_still_live": true,
    "prefer_employer_ats_over_repost": true
  },
  "guidance": ["Run these searches with your own web search tool, ..."]
}
```

Each search carries both forms: `query` + `allowed_domains` for tools with a
domain filter, and `site_query` with the `site:` clause inline for those without.
**Prefer the domain filter.** Measured against the same role and site, it
returned 10 results where `site:` returned 5, with no off-domain noise and a
worst-case age of 142 days against 1,664 — because the restriction is enforced
before ranking rather than matched as page text. The generic career-page sweeps
have no `allowed_domains`, since `careers.*` cannot be expressed as a domain list.

Priority 1 is the platforms that publish an authoritative posted timestamp
(Greenhouse, Lever, Ashby); priority 3 is the generic career-page sweeps, which
are the noisiest. `google_url` is the same search as a clickable link, so you
can spot-check any query by hand.

### `expand_boards`

**The only reliable way to find jobs posted today.** Takes the URLs your
searches returned and pulls the *entire* board each one came from, keeping only
what was genuinely published inside the window.

Search ranks by relevance, which rewards links and engagement that a posting can
only accumulate over time — so a job posted an hour ago effectively never
appears. The company that posted it does, though. Greenhouse, Lever and Ashby
each publish a whole board in one request with an authoritative timestamp per
posting, so a stale hit is a pointer rather than a dead end.

Measured: six search hits aged 11 to 320 days expanded to **844 postings**, of
which exactly one was under 24 hours old — a role published **0.9 hours** before
the run, which no search returned. That ratio, roughly 1 in 800, is precisely why
ranking never surfaces them.

| Parameter | Default | Notes |
| --- | --- | --- |
| `urls` | required | Search results. Greenhouse/Lever/Ashby URLs identify boards; others are ignored. Stale URLs are fine. |
| `freshness_hours` | `24` | Only return postings published inside this window. |
| `roles` | — | Keep titles containing all the words of one term, e.g. `["Product Manager"]`. |
| `include_salary` | `true` | Fetch pay for the postings that pass the filters. |
| `exclude` / `remote` / `limit` | — | As elsewhere; `limit` defaults to 50. |

**Salary needs a second request, and it is worth it.** Board listings almost
never carry pay even when the posting states it, so `include_salary` opens each
surviving posting — Ashby states compensation as a field, the rest bury it in
the description. Across a real run of 37 remote QA jobs this took salary
coverage from 0 to 17.

The extractor is deliberately strict about what counts as pay: three of those
postings mentioned money that it refused — "$10M Series A", "$42 billion in
consumer credit", "$30M Series A". A looser pattern would have reported a
funding round as a salary.

Every result is `freshness_confidence: "high"` — the timestamp is the ATS's own.
Nothing is stored between calls: board names are rediscovered from the URLs each
run, so this adds no company list to maintain.

### What a public dataset can and cannot tell you

A public dataset of 5.2M postings across 32 labelled ATS platforms was surveyed
to decide which platforms were worth supporting. It is a good map of **which
platforms exist and how large each is**, and an unreliable witness to **what any
of them publishes** — it records its own crawler's reach, not the platform's API.

It is not a complete map either. It has no label at all for Teamtailor,
Recruitee, Workable or JobDiva, all four of which publish clean keyless feeds
and are supported here; Teamtailor alone claims over 12,000 customers. Absence
from the dataset is evidence about the crawler, not about the platform — so a
market-share list is worth checking against it, with the caution that such lists
detect **installed technology, not job boards**.

Measured both ways:

- It reports **0%** of JazzHR's 145,000 postings as dated, **13%** of GoHire's,
  and no usable date for JobScore. All three state a date on every posting page
  checked. JobScore's field is `opened_date`, not the `posted_at` the survey
  looked for.
- It reports Greenhouse's `first_published` on **56%** of postings. Sampled
  against ten live boards — 1,246 postings — it is present on **100%**.
- It reports Paycom as **100%** dated. 14% of its 310,000 postings share a single
  date, against ~1% for genuinely dated platforms, and its posting pages carry no
  date at all: a backfill artifact.

So the rule that came out of it: use such a dataset to decide **where to look**,
and never to decide what a platform supports. Fetch one posting and read the
payload — it costs a single request and it reversed the answer four times.

### Which ATS platforms it can expand

Twenty-six platforms can have their whole board read, so a single stale search
hit reaches everything that company posted today. Eighteen of them answer in one
or two requests. The other eight state a date only per posting, and cost a
request each — capped, so a large board cannot run away. Every row below was
checked against a live board; none of it is inferred from a dataset.

<!-- platform-table:start -->

_Generated by `npm run docs:platforms` from `src/core/platformFacts.ts`. **26 platforms** whose whole board can be read: 18 in one or two requests, 8 at one request per posting (capped, so a large board cannot run away). None need a key. Every row was checked against a live board._

| Platform | slug | own search | how the board is read | requests | date field | precision | pay | remote |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **ADP** | `adp` | yes | public career-centre API | per board | `postDate` | to the minute | `payGradeRange` | — |
| **ApplicantPro** | `applicantpro` | yes | page for the site id, then its feed | per board | `startDateRef` | to the day | `minSalary/maxSalary/payTypeFrame` | `workplaceType` |
| **Ashby** | `ashby` | yes | public board API | per board | `publishedAt` | to the minute | `compensation` | `workplaceType, isRemote` |
| **BambooHR** | `bamboohr` | yes | listing, then a detail call per job | per posting | `datePosted (detail)` | to the day | `compensation` | — |
| **Breezy HR** | `breezy` | yes | public board API | per board | `published_date` | to the minute | `salary` | `location.is_remote` |
| **GoHire** | `gohire` | via a group | listing, then JSON-LD per job | per posting | `posted_timestamp / datePosted` | to the day | — | — |
| **Greenhouse** | `greenhouse` | yes | public board API | per board | `first_published` | to the minute | — | — |
| **isolved** | `isolved` | via a group | sitemap, then JSON-LD per job | per posting | `startDateRef / datePosted` | to the day | `minSalary/maxSalary` | `workplaceType` |
| **JazzHR** | `jazzhr` | yes | listing scrape, then JSON-LD per job | per posting | `datePosted (posting page)` | to the minute | — | — |
| **JobDiva** | `jobdiva` | yes | public XML portal feed | per board | `issuedate` | to the minute | `ratemin/ratemax/rateper` | `onsiteflexibility` |
| **JobScore** | `jobscore` | via a group | public board API | per board | `opened_date` | to the day | `formatted_public_compensation` | — |
| **Jobvite** | `jobvite` | yes | JSON-LD, a page fetch per job | per posting | `datePosted` | to the minute | — | — |
| **join.com** | `join` | via a group | __NEXT_DATA__ in the page | per board | `createdAt` | to the minute | `salaryAmountFrom/To` | `remoteType, workplaceType` |
| **Lever** | `lever` | yes | public board API | per board | `createdAt` | to the minute | `salaryRange, salaryDescriptionPlain` | — |
| **Oracle HCM** | `oracle` | yes | public recruiting API | per board | `PostedDate` | to the day | — | `WorkplaceTypeCode` |
| **Paylocity** | `paylocity` | yes | JSON embedded in the listing page | per board | `PublishedDate` | to the minute | — | `IsRemote` |
| **Personio** | `personio` | yes | XML feed per board | per board | `createdAt` | to the minute | — | — |
| **Pinpoint** | `pinpoint` | yes | public board API, then a page fetch per job | per posting | `datePosted (posting page)` | to the minute | `compensation_minimum/maximum` | `workplace_type` |
| **Recruitee** | `recruitee` | yes | public offers API | per board | `published_at` | to the minute | `salary.{min,max,period,currency}` | `remote` |
| **Rippling** | `rippling` | yes | board API, then a page fetch per job | per posting | `createdOn (posting page)` | to the minute | — | — |
| **SmartRecruiters** | `smartrecruiters` | yes | public board API | per board | `releasedDate` | to the minute | — | `location.remote` |
| **Teamtailor** | `teamtailor` | yes | RSS feed per career site | per board | `pubDate` | to the minute | — | `remoteStatus` |
| **Trakstar Hire** | `trakstar` | yes | RSS feed per board | per board | `pubDate` | to the day | — | — |
| **UKG / UltiPro** | `ultipro` | via a group | POST board view | per board | `PostedDate` | to the minute | `PayRange` | — |
| **Workable** | `workable` | yes | public widget API | per board | `published_on` | to the day | — | `telecommuting` |
| **Workday** | `workday` | yes | POST board API, then a detail call per job | per posting | `startDate (detail)` | to the day | — | `remoteType (detail)` |

**Endpoints**

| Platform | endpoint |
| --- | --- |
| ADP | `workforcenow.adp.com/.../staffing/v1/job-requisitions` |
| ApplicantPro | `<token>.applicantpro.com/core/jobs/<siteId>?getParams=…` |
| Ashby | `api.ashbyhq.com/posting-api/job-board/<token>` |
| BambooHR | `<token>.bamboohr.com/careers/list + /careers/<id>/detail` |
| Breezy HR | `<token>.breezy.hr/json` |
| GoHire | `jobs.gohire.io/<token>` |
| Greenhouse | `boards-api.greenhouse.io/v1/boards/<token>/jobs` |
| isolved | `<token>.isolvedhire.com` |
| JazzHR | `<token>.applytojob.com/apply` |
| JobDiva | `www<N>.jobdiva.com/candidates/myjobs/getportaljobs.jsp?a=<account>` |
| JobScore | `careers.jobscore.com/careers/<token>` |
| Jobvite | `jobs.jobvite.com/<token>` |
| join.com | `join.com/companies/<token>` |
| Lever | `api.lever.co/v0/postings/<token>?mode=json` |
| Oracle HCM | `<tenant>.oraclecloud.com/hcmRestApi/.../recruitingCEJobRequisitions` |
| Paylocity | `recruiting.paylocity.com/recruiting/jobs/All/<uuid>` |
| Personio | `<token>.jobs.personio.de/xml` |
| Pinpoint | `<token>.pinpointhq.com/postings.json` |
| Recruitee | `<token>.recruitee.com/api/offers/` |
| Rippling | `api.rippling.com/platform/api/ats/v1/board/<token>/jobs` |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/<token>/postings` |
| Teamtailor | `<token>.teamtailor.com/jobs.rss` |
| Trakstar Hire | `<token>.hire.trakstar.com/jobfeeds/<token>` |
| UKG / UltiPro | `<tenant>.ultipro.com/.../JobBoardView/LoadSearchResults` |
| Workable | `apply.workable.com/api/v1/widget/accounts/<token>?details=true` |
| Workday | `<tenant>.<wdN>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs` |

**Things that would be guessed wrong**

- **ApplicantPro** — An isolved product, sharing its field names. Omitting `getParams` returns a PHP error, not a 400.
- **BambooHR** — The listing dates nothing; the detail endpoint dates everything. `isRemote` is null on every posting seen and is not read.
- **JazzHR** — The public dataset records 0% of 145,000 postings as dated; every posting page states one.
- **JobDiva** — The finest timestamp here — to the minute. `onsiteflexibility` is a share of flexibility, not of attendance: 100 is fully remote.
- **JobScore** — The field is `opened_date`, not the `posted_at` that was guessed at first.
- **Lever** — Pay also hides in a titled `lists[]` section.
- **Paylocity** — The token is a UUID; the readable name in the URL is decorative.
- **Pinpoint** — The board states no date at all, only `deadline_at`. `compensation_visible: false` is honoured.
- **Recruitee** — The only platform here that states currency as its own field. `created_at` can be days earlier.
- **SmartRecruiters** — `compensation` appears on 14–16% but its shape is unverified, so it is not read.
- **Teamtailor** — The sibling `/jobs.json` drops `remoteStatus` and the structured locations.
- **Trakstar Hire** — Formerly Recruiterbox; its feeds still link the old domain.
- **Workable** — Repeats a job once per location under one `shortcode`; rows are collapsed.
- **Workday** — The listing says only "Posted 30+ Days Ago"; the exact date needs the detail endpoint.

<!-- platform-table:end -->

**Searched but not expandable.** A further hundred-odd platforms are searched
by domain and read posting-by-posting through `verify_jobs`, which parses the
schema.org `JobPosting` block Google requires of any indexed ATS page. A hit
there yields that posting, dated and complete — what is lost is the rest of the
board, not the job. CareerPlug is a clean example: no board feed could be found,
but a posting page reads end to end.

**Rejected on evidence, not assumption.** These publish no usable date, so they
can be found but never ranked as new:

| Platform | why |
| --- | --- |
| iCIMS | 283,884 postings carry no date, pay or remote field at all |
| Paycom | 14% of postings share one date — a backfill artifact — and pages carry none |
| Paycor | no date on the listing, none on any job page, no JSON-LD |
| Dayforce | real salary data, no date field anywhere |
| Betterteam | `salary` and `is_remote` on 53%, no date |
| Cornerstone (csod) | API returns 401 |
| Freshteam | discontinued — DNS resolves, connections refuse, freshteam.com 502s |

**Blocked on discovery rather than reading.** Bullhorn's public jobs API is
genuinely unauthenticated and states `dateLastPublished`, `salary` and
`payRate` — but its `cls` and `corpToken` are issued per customer and live only
inside that customer's self-hosted portal, with no host pattern to derive them
from. SuccessFactors portals are session-gated behind a per-tenant CSRF token;
Haufe's umantis tenants are opaque numbers with client-rendered listings; Gupy,
Loxo, Zoho and Crelate all require keys.

Coverage figures are measured against a public companies dataset that **this
code does not read** — see [ATS-COVERAGE.md](ATS-COVERAGE.md) for what it was
used for and the procedure for adding the next platform. The dataset has no
label at all for Teamtailor, Recruitee, Workable or JobDiva, all of which
publish clean keyless feeds, so absence from it is not evidence of anything.

### Caching

Board fetches share a request cache with two separable behaviours, because they
carry very different risk.

**Coalescing (always on, no risk).** The same URL requested while a request is
already in flight shares that response. Nothing can have changed in the interval
because there is no interval. This is not an optimisation so much as a bug fix:
the salary pass fires five concurrent lookups at the same board, and each one
used to open its own connection.

**Reuse with a TTL (off by default).** `BJS_CACHE_TTL_MS` answers from a recent
response. Measured over two searches in one session:

| TTL | requests | vs no cache | worst-case blind spot |
| --- | ---: | ---: | --- |
| none (before) | 36 | — | none |
| coalescing only *(default)* | 22 | **39% fewer** | **none** |
| 30s | 15 | 58% fewer | 1.6% on the busiest board |
| 5m | 15 | 58% fewer | 15% on the busiest board |
| 30m | 15 | 58% fewer | 61% on the busiest board |

**A longer TTL buys nothing.** 30s, 5m and 30m all reach 15 requests, because
the duplication is all within seconds of itself. Past 30s the risk grows and the
benefit does not, so anything longer is pure downside.

The blind spot is the chance a board gains a posting during the TTL, from
measured rates across 8,021 boards (mean 0.24 postings/day, busiest 45.2). At
30s a typical board is at 0.008%; the busiest is at 1.6%.

Nothing is written to disk and nothing survives the process, so the stateless
design holds — this is a request cache, not a job store. Failed responses are
never retained: caching a 429 would turn one bad moment into minutes of them.

**Is it better than the site?** `npm run compare <oracle.json>` takes the site's
own results as ground truth, expands the same employers through their board APIs
and measures both sides. Over 19 employer boards in a 168-hour window:

| | site | mcp |
| --- | ---: | ---: |
| postings surfaced | 21 | 470 |
| still live | 9 | 42 |
| inside the window | 2 | 42 |
| dead-link rate | **43%** | **0%** |
| found only by this | 0 | **40** |

Read it carefully: the site *discovered those employers*, across platforms this
cannot reach. What board expansion adds is reading them exhaustively and
returning nothing dead.

**Checking a platform has not broken.** The unit tests stub the network, so they
prove the parsing handles a known response — they cannot notice a platform
moving an endpoint or dropping a field. `npm run check:ats` hits every source
for real against a known-live board and fails when the contract changes:

```
ok    greenhouse       Wellhub            101 postings, 87 dated
ok    adp              ADA Bureau         20 postings, 4 dated
…
26/26 boards healthy
```

It is deliberately outside `npm test`: it needs network, it is slow, and a third
party being briefly down should not fail a build. Run it on a schedule and
before releases.

**Finding the date on a new platform** is mostly mechanical: fetch a posting,
search the HTML for the current year, and see which field it belongs to. That is
how paylocity, rippling, personio and jobvite were added.

### `verify_jobs`

Turns candidate posting URLs into verified job records. The other half of
`plan_search`: you searched, this establishes what is real.

| Parameter | Default | Notes |
| --- | --- | --- |
| `urls` | required | Up to 100. Strings, or `{url, title, snippet}` to pass search hints through. |
| `freshness_hours` | `24` | Drop postings published outside the window. `0` skips it. |
| `drop_undated` | `false` | Drop postings whose date could not be established, rather than flagging them. |
| `require_live` | `true` | Confirm each posting is still open. |
| `exclude` | — | Terms or companies to filter out. |
| `limit` | `25` | Maximum to return. |

Returns `{ jobs, rejected, warnings, meta }`. Everything discarded appears in
`rejected` **with a reason** — "the posting is closed", "posted before the 24h
window", "not live: redirected to …" — so the assistant can say *"3 of those are
already filled"* rather than silently dropping them.

Its posted dates beat any search engine's recency filter. An engine's "past 24
hours" is a guess about when it crawled the page; `first_published` is when the
job actually went up.

#### The freshness gap in this path

`plan_search` + `verify_jobs` handles *what is real* better than anything else
here, but it inherits one weakness: most host web-search tools have **no recency
filter**. They will happily return a posting from three weeks ago.

`verify_jobs` then does the right thing — drops it as outside the window — but if
the whole result set is old, almost nothing survives. In a measured run of 21
URLs from a real host search: 5 already dead, 9 outside the 24-hour window, 1
verified. The survivors skew toward *undated* postings, because a posting with a
real ATS timestamp can be proved stale while an undated one is kept and flagged.

So if you see lots of stale rejections and few high-confidence results, the fix
is upstream: use a search with a date filter, or widen `freshness_hours` and let
the verified ATS dates do the ranking. `find_jobs` with a real backend does not
have this problem, because it passes the engine's own recency filter.

### `find_jobs`

Runs the whole pipeline: fan out one targeted search per ATS,
enrich each hit from the platform's own API where one exists, dedupe, filter by
freshness, then verify every apply link still resolves.

| Parameter | Default | Notes |
| --- | --- | --- |
| `roles` | required | Titles to search. Each is searched separately across every source. |
| `keywords` | — | Skills or domain terms. Two or three at most; each one narrows results. |
| `location` | — | Plain term, e.g. `"United States"`, `"London"`. |
| `remote` | include | Set `false` to exclude remote-focused results. |
| `freshness_hours` | `24` | The window this tool is built around. |
| `seniority` | — | `intern`…`director`. |
| `sources` | all non-aggregator | Subset of ATS slugs; see `list_sources`. |
| `exclude` | — | Terms or companies to filter out. |
| `limit` | `25` | Capped at 50. |

Returns `{ jobs, warnings, meta }`. Each job:

```json
{
  "id": "9f1c2e...",
  "title": "Senior Product Manager",
  "company": "Acme",
  "location": "Remote, US",
  "remote": true,
  "posted_at": "2026-08-22T09:14:00.000Z",
  "freshness_confidence": "high",
  "source": "greenhouse",
  "apply_url": "https://job-boards.greenhouse.io/acme/jobs/1234567",
  "snippet": "Acme is looking for a product manager to own..."
}
```

`freshness_confidence` is the honest part. `high` means an authoritative ATS
timestamp; `low` means `posted_at` is `null` and nothing verified when the job
went up — the posting is still real, but do not describe it as fresh.

### `list_sources`

The supported ATS platforms, their slugs, which are searched by default, and
which expose an authoritative posted timestamp.

### `refine_search`

Takes a previous `find_jobs` input plus `broaden`, `narrow`, or `more_recent`
and returns an adjusted input to run again. Useful when the first pass came back
too thin or too noisy. It does not search on its own.

There is deliberately **no resume-parsing tool**. The assistant reads the resume;
the server only searches.

## HTML report

A result set becomes a standalone page styled like briansjobsearch.com — one
file, no server, no build step, opens from disk. Reachable two ways: the
`render_report` MCP tool, and the `bjs report` CLI.

### `render_report` (MCP)

The last step of every run that produced more than a couple of jobs. It renders,
writes the file, and **opens it in the user's browser**.

```jsonc
{
  "jobs": [ /* straight from verify_jobs or expand_boards, unchanged */ ],
  "title": "QA / SDET — Remote US",
  "window": "168",
  "query": "QA roles, remote US, past 7 days"
}
```

| Parameter | Default | Notes |
| --- | --- | --- |
| `jobs` | — | Pass through what the other tools returned. This renders what it is given, so anything invented here reaches the reader looking authoritative. |
| `title` | — | Heads the report. |
| `window` | narrowest with jobs | **Set this to the window the search used.** The page filters client-side and defaults to 24h, so a 7-day search rendered without it opens empty. |
| `query` | — | The search, echoed back for context. |
| `path` | timestamped file in the temp dir | Timestamped so a second run never overwrites a report still open. |
| `open` | `true` | Opens in the desktop's default browser. |

Opening is **best-effort by design**. An MCP server can run in a container, in
CI, or over SSH, where there is no browser and nobody watching; on Linux without
`DISPLAY` or `WAYLAND_DISPLAY` it does not even try, since `xdg-open` would exit
0 having done nothing. The file is on disk before any of this is attempted, so a
failure to open costs nothing — the tool still succeeds and returns `opened:
false` with the reason. Give the user the path either way.

Analytics are off for this tool: a local file has no hostname to report under,
and opening a file is not a site visit.

### Naming a company directly

`expand_boards` reads a whole board, but only once it knows the token — and
tokens come from search results. That leaves a hole with a sharp edge: **a
company whose indexed postings do not match your query is invisible, and so is
every role on its board.**

Alteva RCM demonstrated it. Their Greenhouse board carries 39 postings, almost
all medical coding and accounts-receivable roles, so no QA search ever surfaced
the company — while two QA roles sat on that board, posted 100 minutes earlier.
Nothing was wrong with the query or the expansion; the token `altevarcm` had
simply never been revealed.

None of these platforms publishes a board index, so there is nothing to
enumerate — `sitemap.xml` and a boards index both 404 on Greenhouse. When the
company is already known, pass its name:

```jsonc
{ "companies": ["Alteva RCM"], "roles": ["QA"], "freshness_hours": 72 }
```

Candidate tokens are derived from the name and probed against each platform:
`altevarcm`, `alteva-rcm`, `alteva`, and so on. Legal suffixes are dropped, and
the run-together form is tried first, since a division name is usually
registered that way. Names that resolve to nothing are reported in `warnings` —
"no board found" and "no open roles" are different answers, and only the second
is about the company.

Stateless like the rest of discovery: no company list is stored, and each name is
resolved by asking the ATS whether that board exists.

## Wellfound

Wellfound is the one source neither route reaches. It publishes no per-company
board API, and `/company/<name>` and `/company/<name>/jobs` answer **403** to
anything that is not a browser — so the trick that makes Greenhouse, Lever and
Ashby work, where one stale hit expands into a whole board, has nothing to grip.
Search indexes it poorly: a posting hours old is simply absent, and four
different queries for a real, live Senior QA Engineer role returned nothing.

Its `/role/` browse pages do serve. `robots.txt` disallows `/search`, `/u/`,
`/re/`, `/_jobs/` and the query-parameter job forms, and permits `/role/` and
`/jobs/`; the sitemap it declares holds only marketing pages. So the browse
pages are the one sanctioned way in, and `discover_wellfound` reads them:

```
/role/r/<role>              the remote list
/role/l/<role>/<location>   the located list
```

Two things make this less simple than it looks. Seniority is not part of a role
slug — `senior-qa-engineer` is not a page, `qa-engineer` is. And an unrecognised
slug **does not 404**: `/role/r/nonsense-role-xyz` returns 200 with 51 unrelated
jobs, so every result is filtered against the requested titles before being
returned. Without that a typo yields a page of noise that looks like results.

It returns URLs rather than jobs, because the browse page carries no trustworthy
timestamp; `verify_jobs` then reads each posting, where Wellfound emits a proper
schema.org `JobPosting` with `datePosted` and `baseSalary`.

**Wellfound rate-limits hard.** A burst of about ninety requests earned a 429 on
every subsequent call, including postings that had read perfectly a minute
earlier. Discovery is paced and stops the moment it is refused. When `verify_jobs`
reports the host blocked a request, those postings are *not* gone — wait and
retry rather than recording them as dead.

### `bjs report` (CLI)

```bash
bjs find --roles "QA Engineer" --json > jobs.json
bjs report --in jobs.json --out report.html --title "QA jobs, remote"
```

| Flag | Notes |
| --- | --- |
| `--in` | A `find`/`verify`/`expand` JSON result. Reads stdin when omitted. |
| `--out` | Output path. Default `report.html`. |
| `--title` / `--query` | Heading and the search echoed back. |
| `--sponsors` | JSON array of `{campaign, weight, copy, linktext, url}`, rotated by weight. |
| `--window` | Range to open on: `24`, `48`, `72`, `168`, `all`… Defaults to the narrowest with jobs. |
| `--no-analytics` | Omits the Simple Analytics pageview beacon, which is otherwise included. |
| `--analytics-hostname` | Hostname the beacon reports under. Default `reports.briansjobsearch.com`. |

The window picker sits in the results heading — *QA - Past 72 Hours (3)* —
offering the site's ten ranges in the site's order, each showing how many jobs
fall in it, with empty ones disabled. The report opens on the narrowest range
that actually contains something, since postings drop roughly twelvefold at
weekends and a 24-hour default would often load an empty page.

`?mode=dark` and `?mode=light` force the theme, as on the site; otherwise it
follows the reader's system setting.

It sorts by **how new a posting is**, not by ATS. The site groups by platform
because it generates links and the platform is all it knows; these records carry
real publish timestamps, so "Posted today / Yesterday / Earlier this week"
answers the question the reader actually arrived with. Window buttons re-filter
client-side, and the reviewed checkboxes persist in `localStorage` — the site's
own checkboxes reset on reload.

Every posting states its salary or says it is not stated, and any date weaker
than an authoritative ATS timestamp is labelled as such.

### Sponsors and analytics

The sponsor slot takes the same shape the site uses — a weighted rotation, one
shown per load, marked `rel="sponsored"`. Passing `--sponsors` is all it needs.

Reports include the same Simple Analytics pageview beacon the site uses, so
placements can be measured. It sets no cookies and collects no identifiers, and
the report keeps search terms out of the recorded URL — opening a report does
not reveal what was searched for. `--no-analytics` leaves it out.

## CLI

The same core, without an MCP client:

```bash
bjs plan --roles "Product Manager" --freshness 24    # the search plan, as JSON
bjs expand --urls "https://jobs.ashbyhq.com/acme/abc" --roles "Product Manager" --freshness 24
bjs verify --urls "https://job-boards.greenhouse.io/acme/jobs/1,https://..."
cat urls.txt | bjs verify --freshness 24             # or pipe URLs in
bjs find --roles "Product Manager" --remote --freshness 24
bjs find --roles "Staff Engineer,Principal Engineer" --location "United States" --limit 10 --json
bjs sources
bjs queries --roles "Product Manager"   # print the searches without running them
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `BJS_SEARXNG_ENDPOINT` | `http://127.0.0.1:8080` | Where to find a SearXNG instance. |
| `BJS_SEARXNG_ENGINES` | all | Comma-separated engine subset for SearXNG. |
| `BJS_OPENSERP_ENDPOINT` | `http://127.0.0.1:7000` | Where to find an OpenSERP instance. |
| `BJS_CDP_ENDPOINT` | `http://127.0.0.1:9333` | Where to find a debuggable Chrome. |
| `BJS_CAPTCHA_WAIT_MS` | `180000` | How long to wait for you to solve a challenge. `0` disables. |
| `BJS_SEARCH_INTERVAL_MS` | provider default | Gap between queries. The browser backend defaults to 15s. |
| `BJS_COOLOFF_MS` | `300000` | How long the whole sweep stands down after a challenge. |
| `BJS_MAX_CHALLENGES` | `5` | Abandon the sweep after this many challenges. |
| `BJS_SEARCH_PROVIDER` | auto | Force `openserp`, `chrome`, `serper`, or `scrape`. |
| `BJS_SEARCH_ENGINE` | `google` | Engine for the browser backend: `google`, `bing`, `duckduckgo`, `brave`. |
| `BRAVE_API_KEY` | unset | Official [Brave Search API](https://api-dashboard.search.brave.com) key. **The recommended backend.** |
| `SERPER_API_KEY` | unset | Uses [serper.dev](https://serper.dev) (Google) for discovery when no browser is available. |
| `BJS_LOG_LEVEL` | `info` | `silent`, `error`, `warn`, `info`, `debug`. Logs go to stderr only. |
| `BJS_USER_AGENT` | project UA | Override the outbound user agent. |

See [Search backends](#search-backends) for how these interact. With no browser
and no key the server falls back to scraping, which degrades under load and says
so in `warnings` rather than failing.

## Validating coverage

`npm run validate` grades the pipeline against BJS itself. Because BJS generates
searches rather than serving a result set, the ground truth for a query is the
union of results behind every per-ATS link BJS would render for it. The harness
rebuilds those queries verbatim, runs `find_jobs` over the same query, and
reports:

- **Recall** — how much of BJS's set we recovered
- **Extras** — what we found that BJS did not (upside, or noise)
- **Dead-link rate** — returned links that no longer resolve
- **Freshness accuracy** — high-confidence results genuinely inside the window

Results land in `validation-report.md`, with the specific missed jobs and dead
links named so you know which query pattern or source to fix. The bar lives in
`test/queries.json`: recall ≥ 70% on common roles, dead links ≤ 5%, freshness
accuracy ≥ 90%.

```bash
npm run validate                        # every query in the suite
npm run validate -- common-role-remote-us   # one of them
```

The committed `validation-report.md` is a real run, not a mock-up — and it is a
run in which **every discovery query was blocked**, so it reports `no data`
rather than a passing grade. That is the harness working correctly: it will not
manufacture a number it could not measure. To get a real grade, set
`SERPER_API_KEY` and run it again.

Queries in the suite that carry a `sources` list are scoped so they can be run
key-free; the unscoped ones sweep all 48 sources and need a paid provider.

Unit tests for the deduper, freshness filter, and liveness check:

```bash
npm test
```

## Limitations

- **`find_jobs` needs a search backend; the delegated pipeline needs nothing.**
  `plan_search` + `expand_boards` + `verify_jobs` runs on your assistant's own
  web search and is the intended path. `find_jobs` searches server-side instead,
  so it needs a backend configured; without one it falls back to scraping HTML
  endpoints, which get challenged under load, and those runs return partial
  results with a warning explaining the gap rather than failing.
- **Freshness is only as good as the timestamp.** Twenty-six platforms publish
  an authoritative one and are listed above with the field it comes from;
  eighteen of those are good to the minute, the rest to the day. Everywhere else
  it is schema.org markup on the posting page, or nothing at all — and the tool
  says which, per job.
- **Coverage is a sample, not an index.** Each search returns a page of results,
  not every matching posting. This finds fresh jobs; it does not enumerate them.
- **The server stores nothing and tracks nothing.** No accounts, nothing written
  to disk, no searches recorded; it calls only the search backend, the ATS APIs,
  and the postings themselves. Your resume never reaches it. Generated HTML
  reports are separate — they carry a pageview beacon unless you pass
  `--no-analytics`.
- **Not in v1:** application tracking, saved searches, monitoring, alerts, or a
  hosted server.

## Credit

The methodology is Brian Batt's, built during a layoff in February 2023 and given
away free at [briansjobsearch.com](https://briansjobsearch.com). This project
packages it for AI assistants; the site is the original and the authority.

## License

MIT
