# briansjobsearch-mcp

An MCP server that finds **fresh, still-live job postings straight from company
applicant tracking systems** — Greenhouse, Lever, Ashby, Workday, BambooHR,
Teamtailor, Recruitee and fifty-odd more — using the
[Brian's Job Search](https://briansjobsearch.com) methodology.

Paste your resume into your AI assistant and say _"find jobs posted in the last
24 hours that are relevant to me."_ You get back a short ranked list of real
postings with copy-paste apply links that have been checked to still resolve.

**The delegated workflow needs no API keys, browser, or server-side search-engine
scraping.** Your assistant searches with its own web search; this server reads
public, keyless ATS boards and postings directly. The optional `find_jobs`
workflow uses a [search backend](docs/search-backends.md), which may need API
keys or scrape search-engine HTML. Browser search is available only outside MCP
stdio and requires the operator to opt in with their own debug-enabled browser.
The server does not bypass authentication or solve CAPTCHAs; browser challenges
are handed to the operator.

**Why 24 hours matters.** Most postings reach LinkedIn and Indeed through
scheduled feed scrapes, a delay of roughly 6 to 72 hours. Searching the ATS
directly means applying while few other people have seen the job. See
[METHODOLOGY.md](METHODOLOGY.md).

> v1 is a prototype. It runs locally over stdio, keeps sweep state in memory for
> the life of the process, and may write HTML reports and learned board tokens
> to disk. It does not see your resume. Read [Limitations](#limitations) and
> [what it stores](docs/data-retention.md) before relying on it.

## The one constraint that shapes everything

The persistent catalog stores **board identities, never job postings**. The
server ships a board catalog and can append learned boards and matched-family
associations to local JSONL files. Sweeps, fetched postings, and request caches
live in process memory; HTML reports are files the user chooses to keep. See
[data retention](docs/data-retention.md) for defaults and off switches.

One thing follows from it: **freshness cannot come from anything we store.** So
it comes from the only place that actually knows — the ATS itself. The platforms
listed in the [generated table](#which-ats-platforms-it-can-expand) publish an
authoritative timestamp on their own board, and
`expand_boards` reads it.

That is what removes the need for a keyed, date-filtered search backend. Search
is used to find out **which companies are hiring on which ATS**, which it is
good at and which does not need to be fresh. A search result from six months ago
is a perfectly good pointer to a company; the board behind it is then read
today, with today's timestamps.

Which matters, because search cannot do freshness at all. `npm run bench`
measures it. Four strategies, 29 results, ages taken from authoritative ATS
timestamps:

| Strategy                      | fresh <24h | dead | median age | oldest    |
| ----------------------------- | ---------- | ---- | ---------- | --------- |
| recency words in the query    | **0 (0%)** | 38%  | 12.1d      | **1664d** |
| narrow, low-competition title | **0 (0%)** | 50%  | 41.0d      | 319.9d    |
| plain BJS greenhouse query    | **0 (0%)** | 50%  | 21.4d      | 30.3d     |
| plain BJS lever query         | **0 (0%)** | 80%  | 6.3d       | 6.3d      |

**Nothing under 24 hours, from any of them**, and a 4.5-year-old posting still
ranking. Relevance ranking rewards the links and engagement that only time
accumulates, so age is _anti-correlated_ with rank — the opposite of what a job
seeker needs. No query rewriting fixes that, and no recency filter fully fixes
it either, because a posting hours old has not been indexed yet at all. Reading
the board directly is the only thing that does. (The `after:` text operator is
not honoured either — it matches "2026" as a string in job titles.)

Asking _explicitly_ is worse than not asking. Holding role and site scope
constant and varying only the wording:

| Query                             | fresh <24h | median age | oldest |
| --------------------------------- | ---------- | ---------- | ------ |
| `… "posted in the past 24 hours"` | **0 (0%)** | **1143d**  | 1664d  |
| `…` (same query, phrase removed)  | **0 (0%)** | 23d        | 219d   |

The phrase made results _49x older_, because it is not a filter — it is an extra
relevance constraint, and only pages with enough accumulated text and authority
match a rare literal string. Those are the oldest pages on the site. A posting
page never contains that sentence anyway; it carries `datePosted` in JSON-LD.

Tellingly, the snippets themselves said things like _"posted 3 days ago"_ — the
index holds the freshness data, it just exposes no way to filter on it. That is
why `verify_jobs` reads the ATS timestamp directly instead.

Run `npm run bench strategies.json` to test any new idea the same way rather
than arguing about it.

## Two ways to run it

BJS's value is knowing **which searches to run**, not holding a job database.
That leaves two ways to get from a role to a list of jobs, and this server
supports both.

|                 | `plan_search` + `expand_boards` + `verify_jobs` — delegated | `find_jobs` — direct                                         |
| --------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| Who searches    | Your assistant, with its own web search                     | The server, itself                                           |
| Setup           | Nothing — no key, no browser                                | Needs a [search backend](docs/search-backends.md) configured |
| Reliability     | High — no scraping, no CAPTCHAs                             | Depends entirely on that backend                             |
| Cost            | None                                                        | Depends on the backend                                       |
| Returns         | The queries, then verified `Job` objects                    | Finished, verified `Job` objects                             |
| Board expansion | you call `expand_boards`                                    | done for you, unless `expand_boards: false`                  |

The delegated pair splits the work where each side is strong. Your assistant
already has a web search that never meets a CAPTCHA, so it does the searching.
It cannot read Greenhouse's `first_published`, expand a whole board from one
stale hit, or tell whether a posting has been filled — so `expand_boards` and
`verify_jobs` do that.

### The full delegated pipeline

```
plan_search ──> sweep_results (poll) ──┐
                board_discovery + precise searches (your web search) ──┤
                                                                       ├─> expand_boards -> verify_jobs -> render_report
catalog_boards (only if plan_search did not run) ──────────────────────┘
```

By default `plan_search` also starts an exhaustive catalog sweep server-side
(same work as `deep_sweep`) and returns `sweep_id`. Poll `sweep_results` every
few seconds while you run the web searches — cross-company indexes answer in
seconds, the catalog takes longer. Pass `full_sweep: false` for a plan only.
Pass `use_catalog: false` for search-only (no background sweep, same as
`find_jobs` with that flag).

`find_jobs` performs all of this internally when `use_catalog` is on — it
expands boards on its own and sweeps the catalog alongside its searches, so a
direct run is not the degraded one. That route uses a **12s catalog sample** by
default; pass `full_sweep: true` on `find_jobs` to start the same hour-long
background sweep `plan_search` starts automatically. The delegated route exists
because your own web search beats a scraper, not because it does less.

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
Security's _Software **Development** Engineer in Test_, and no QA phrase matches
Sauce Labs' _Playwright Specialist Sales Engineer_. Measured on one run, two
bare sweeps surfaced **eight Greenhouse boards that five precise QA queries
missed**, carrying jobs the precise queries never saw.

There is no way to enumerate boards from the platforms themselves — Greenhouse
serves a per-board API but publishes no index of boards, and neither do Lever or
Ashby. Two things stand in for the index that does not exist. Broad sweeps are
one. `catalog_boards` is the other.

### `catalog_boards`: the board list, without a search engine

```
catalog_boards({ sources: ["ashby"], country: "united states",
                 industry: "computer software", limit: 50, offset: 0 })
  -> expand_boards({ boards, roles: ["QA Engineer", ...], freshness_hours: 24 })
  -> page with next_offset until you have enough, or run out of budget
```

<!-- prettier-ignore-start -->
<!-- catalog-summary:start -->

**198,334 board rows across 27 catalog platforms**, shipped in a 3.72 MB gzipped snapshot. Catalog platforms are distinct from discovery sources and the expandable platforms listed below.

<!-- catalog-summary:end -->
<!-- prettier-ignore-end -->

The catalog is shipped as a gzipped file — no network, no credentials, no
Hugging Face at request time. It takes **no job title**: titles are matched against postings that have actually
been fetched, inside `expand_boards`, where widening a role costs nothing
because the board is already in memory.

It stores **boards, never postings** — no titles, no dates, no salaries. Every
posting and every timestamp still comes from a live ATS fetch, so a row that has
gone stale costs one wasted request, not a wrong answer. And it never claims to
be complete: every response carries the slice size and the page it covered,
because a partial list reported as a total is how "no QA jobs" gets said about a
platform holding hundreds.

Catalog first, search second. Search is now how you reach the employers the
catalog does not know — and there are many — rather than the only way in. See
[ATS-COVERAGE.md](ATS-COVERAGE.md#the-board-catalog) for what it holds and what
it deliberately does not.

### Reaching a board without a search engine

The catalog is one of five routes, and none of them involves ranking. In cost
order:

| Tool                 | What it costs           | What it gives                                                                                                                                            |
| -------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vendor_search`      | one request per title   | every company on SmartRecruiters and Workable — the two platforms that publish a cross-company index — with their own timestamps, and their board tokens |
| `catalog_boards`     | none                    | every shipped board token, filtered by platform, country and industry                                                                                    |
| `scan_site`          | one or two requests     | a company domain → its ATS board, read from the company's own site                                                                                       |
| `discover_bluesky`   | ~20 requests            | boards named in Bluesky's curated jobs feeds — 7 the catalog lacked, on one run                                                                          |
| `expand_career_page` | one request, or a dozen | employers with no ATS at all, from their own schema.org markup                                                                                           |

Whatever any of them reaches is remembered, so a board found once is one request
away for ever after — see [learned boards](ATS-COVERAGE.md#learned-boards).

### Long searches

`plan_search` starts this work by default and returns `sweep_id`. `deep_sweep`
does the same when you want a second sweep or did not call `plan_search`. Both
read the whole catalog — the better part of an hour — so neither can be a single
blocking tool call. Each starts a sweep and returns an id; `sweep_results` hands
back what is new since a cursor, so an assistant shows each job as it arrives
rather than nothing for an hour and then everything. `bjs sweep --roles "…"
--all` does the same in a terminal.

The assistant's delegated web searches use its own search service, not the
user's browser. The separate background sweep contacts ATS sites from the
machine running the MCP server. If an ATS throttles that activity, other visits
from the same network may briefly be slowed or refused. The sweep does not
automate or send requests through the user's browser. The adaptive limiter
backs off and reports throttled platforms, but it cannot prevent every
provider-level block. Start a full sweep only with the operator's knowledge,
and narrow it by source, country or industry when practical.

A second catalog sweep can reuse whole-board postings fetched within thirty
minutes by default (`max_age_ms: 1800000`). This is the bounded, compressed
in-memory posting cache, separate from the HTTP request cache controlled by
`BJS_CACHE_TTL_MS`, whose TTL defaults to zero. Asking about a different role
can filter postings already in memory. Measured over one slice of
608 boards: 7.8s for the first role, 0.3s, 0.2s and 0.2s for the next three.
`expand_boards` fetches live by default (`max_age_ms: 0`); callers can explicitly
opt into posting-cache reuse. Neither cache persists across process restarts.

**The order boards are read in is a permutation, never a filter.** A sweep reads
every board in the shipped catalog, almost none of which will ever carry the
role being looked for, so the order decides whether results arrive over the
first minute or the ninth.
Two signals reorder the slice: boards a past sweep actually matched for this
kind of role, and boards whose catalogued industry is one the role concentrates
in. Both cover every role family the search asked about, so a sweep for a
software role and a clinical one reads the likely boards for both rather than
ordering one behind the other. Every other board is still read, immediately afterwards, in its original
catalog order — so a board whose industry the dataset never recorded, or that
nothing has ever been seen on, costs a later read and never a missed job. An
exhaustive sweep returns the same set of postings whatever order it read them in.

Measured against catalog order on the live catalog, over the first 90 seconds of
the catalog leg: early yield improved in 8 of 8 paired trials across four role
families, and a "Registered Nurse" sweep went from 1 job to 129. A third signal —
ordering platforms by how often their boards had carried the role — was measured
and **removed**: block-sorting a slice by platform made the first thousand boards
100% one ATS, which found zero jobs in two live trials where the same sweep
without it found thirteen. `npm run bench:sources` is the unbiased survey that
would be needed to redo it properly.

Roles the server does not recognise get no ordering at all, and it says so in
`warnings` rather than reading quietly for an hour. Only families that genuinely
concentrate in a few industries carry an industry hint: every company on earth
employs an accountant and a recruiter, so a hint for those would push real
answers back as often as forward.

**`expand_boards` is the step it is tempting to skip, and the one that costs the
most to skip.** Search engines rank on accumulated links, so a job posted today
is effectively invisible to them — while the company that posted it ranks fine.
`expand_boards` turns that stale hit into the company's entire board, read from
the ATS with authoritative timestamps.

Skipping it fails _silently_: you still get jobs, the run still looks like it
worked, and everything published in the last day or two is simply absent. In one
real run a five-title QA search across Greenhouse, Lever and Ashby returned six
live jobs and missed a posting that had gone up four hours earlier at Sauce Labs
— a company whose board holds seven postings total. Adding `expand_boards` over
the same result URLs read 52 boards and 1,821 postings in 3.7 seconds and found
it immediately, along with four others.

The other half of what gets missed is **too narrow a role list**. Employers name
the same job many ways, and searching only the phrase the user said loses the
rest. When `full_sweep` is on (the default for `plan_search`), adjacent titles
are included in `searches` automatically — asking for QA also searches SDET,
Test Engineer, Quality Engineer, and Software Engineer in Test. The background
sweep widens the same way. `plan_search` still lists `suggested_adjacent_roles`
for anything you may want to add manually. `expand_boards` widens automatically,
since matching more titles against postings already in memory costs nothing.

That division matters more than it sounds. Search engines serve dead postings
routinely: of five Greenhouse links returned for a real query, **two had already
been taken down** — both redirecting to an `?error=true` board root. A search
result alone cannot tell you that.

**Your assistant's search does not need a date filter.** It used to matter, and
it no longer does: `expand_boards` gets freshness from the board rather than
from the result. What search is for here is revealing _which companies_ are
hiring on which ATS — a stale hit does that as well as a fresh one.

That is the whole reason this needs no key. The server hands over the exact
ATS-targeted queries; your assistant runs them with the search it already has;
the boards behind the results are then read directly.

`find_jobs` exists for hosts with no web search of their own, or when you want
the whole pipeline server-side. It searches server-side and so does need a
[search backend](docs/search-backends.md) — optional, and not the intended path.

## Install

Requires Node.js 20.18.1 or newer. Runs on macOS, Linux, and Windows.

> **The npm package is not published yet.** Until public package distribution is
> enabled, install by cloning this repository and building it locally.
>
> - **`dist/` is not in git.** After clone, run `npm install` (the `prepare`
>   script runs `npm run build` automatically) or `npm install && npm run build`
>   explicitly before starting the server.
> - **`npx briansjobsearch-mcp`** does not work until the npm package is
>   published. [server.json](server.json) describes future npm and MCP Registry
>   distribution; it is not an install source.

### Clone and build

```bash
git clone https://github.com/elearningplugins/briansjobsearch-mcp
cd briansjobsearch-mcp
npm install
```

`npm install` keeps the TypeScript compiler, property-testing tools, and local
mutation-testing tools available. For a production-style clone, build and test
first, then remove development-only packages:

```bash
npm ci
npm test
npm prune --omit=dev
```

The compiled `dist/` server and its runtime dependencies remain. Run `npm ci`
again before developing or running mutation tests. Once the package is
published, normal npm consumers will not install its `devDependencies` in the
first place.

### Claude Code

```bash
claude mcp add briansjobsearch -- node "$PWD/dist/src/mcp/index.js"
```

Convenience alternative (requires `npm` on your `PATH`; add `--silent` so npm
does not write its lifecycle banner to stdout — the MCP transport channel):

```bash
claude mcp add briansjobsearch -- npm start --silent --prefix "$PWD"
```

Remove it again with `claude mcp remove briansjobsearch`. No API key is required
for the default delegated workflow (`plan_search` + your host's web search).

### Claude Desktop and Cursor

`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`%APPDATA%\Claude\claude_desktop_config.json` on Windows, or `.cursor/mcp.json`
/ `~/.cursor/mcp.json` for Cursor. Point at the built server with an **absolute
path** to `dist/src/mcp/index.js` — byte-clean stdout, no dependency on
`npm` being on the GUI app's `PATH`:

```json
{
  "mcpServers": {
    "briansjobsearch": {
      "command": "node",
      "args": ["/path/to/briansjobsearch-mcp/dist/src/mcp/index.js"]
    }
  }
}
```

See [docs/mcp-stdio-config.local.example.json](docs/mcp-stdio-config.local.example.json).

**Alternative (Cursor):** if `npm` resolves in your environment, you can set
`cwd` to the clone and run `npm start --silent` — the `--silent` flag keeps
npm's lifecycle banner off stdout. Cursor honors `cwd`; Claude Desktop may not,
so prefer the direct `node` form above for Desktop especially on macOS (minimal
`PATH`) and Windows (`npm.cmd` vs `npm`).

```json
{
  "mcpServers": {
    "briansjobsearch": {
      "command": "npm",
      "args": ["start", "--silent"],
      "cwd": "/path/to/briansjobsearch-mcp"
    }
  }
}
```

A published-npm example lives in
[docs/mcp-stdio-config.npm.example.json](docs/mcp-stdio-config.npm.example.json)
for after release.

Restart the client, then ask it to list its tools. Ten should appear:
`catalog_boards`, `expand_boards`, `expand_career_page`, `find_jobs`,
`list_sources`, `plan_search`, `render_report`, `scan_site`, `sweep_results`,
and `verify_jobs`. `plan_search` and `list_sources` need no network, so they
are the quickest check that the server is wired up correctly.

Six more are registered but not listed: `deep_sweep`, `discover_bluesky`,
`discover_hacker_news`, `discover_wellfound`, `refine_search`, and
`vendor_search`. Each is an internal leg a search now runs on its own, and
offering them spent about eighteen thousand tokens of a client's context on
this server's own call graph before a single search ran. **They remain callable
by name** — hiding is not removing, and nothing that already calls one of them
breaks. Set `BJS_ADVANCED_TOOLS=1` to list them again.

### Once the repo is public

```bash
claude mcp add briansjobsearch -- npx -y github:elearningplugins/briansjobsearch-mcp
```

Claude Desktop / Cursor can use `"command": "npx"` with
`"args": ["-y", "github:elearningplugins/briansjobsearch-mcp"]` instead of the
local `node` path above.

### Once the package is on npm

After the publish steps in [CONTRIBUTING.md](CONTRIBUTING.md#public-distribution-opt-in), `npx -y briansjobsearch-mcp@<version>`
works and matches [server.json](server.json).

### Runtime data (optional)

By default the server may write two JSONL files under
`~/.local/state/briansjobsearch/` (`learned-boards.jsonl`, `matched-boards.jsonl`)
and HTML reports under a `briansjobsearch-reports` folder in the system temp directory. In a locked-down environment,
set **`BJS_LEARNED_BOARDS=off`** and **`BJS_FAMILY_MEMORY=off`** (independent
switches — turning off one does not disable the other), and set **`BJS_REPORT_DIR`**
to a dedicated folder. No elevated permissions are required.
See [docs/data-retention.md](docs/data-retention.md).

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

Returns the search plan **and**, by default, starts an exhaustive catalog sweep
server-side. You get `sweep_id` to poll with `sweep_results` while running the
web searches yourself. One query per ATS platform, already scoped and ordered by
priority, plus instructions for turning results into verified jobs. Takes the
same parameters as `find_jobs`.

| Parameter                             | Default on `plan_search` | Notes                                                                                                                           |
| ------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `full_sweep`                          | `true`                   | Starts the background sweep. Pass `false` for a plan only.                                                                      |
| `use_catalog`                         | `true`                   | Pass `false` for search-only — no sweep, same contract as `find_jobs`.                                                          |
| `sources`                             | all non-aggregator       | Also limits the sweep: SmartRecruiters/Workable indexes run only when those slugs are included.                                 |
| `freshness_hours`                     | `24`                     | Applied by the sweep and the search plan.                                                                                       |
| `role_breadth`                        | `broad`                  | Controls catalog title matching in the sweep. Full-sweep **search** widening is always broad (QA includes Test Engineer, etc.). |
| `keywords` / `location` / `seniority` | —                        | Used in web-search queries only; **not** applied by the background sweep. See `sweep_filter_contract`.                          |

The response includes `sweep_filter_contract`: what the background sweep honors
(roles, freshness, sources, catalog filters) vs what you must refine through web
searches (`keywords`, `location`, `seniority` when present).

```json
{
  "full_sweep": true,
  "sweep_id": "a1b2c3d4",
  "sweep_status": "running",
  "sweep_filter_contract": {
    "applies": { "roles": ["QA", "SDET", "Test Engineer", "..."], "freshness_hours": 24 },
    "not_applied": ["location"],
    "note": "The sweep reads every board in the selected catalog slice..."
  },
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
  "instructions": { "target_results": 25, "freshness_hours": 24 },
  "guidance": ["A full catalog sweep is already running server-side...", "..."]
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

### `sweep_results`

Poll what a running or finished sweep has found. `plan_search` returns
`sweep_id` by default; pass it here every few seconds. Use `since` (the previous
`next_cursor`) to get only new jobs.

Each response includes `meta.filter_contract` (same semantics as
`sweep_filter_contract` on `plan_search`): roles and freshness the sweep applied,
and which plan fields were left to your web searches. Report `boards_read` of
`slice_total` while the sweep is running — a sweep in progress is a sample, not
completeness.

### `expand_boards`

**The only reliable way to find jobs posted today.** Takes the URLs your
searches returned and pulls the _entire_ board each one came from, keeping only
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

| Parameter                      | Default  | Notes                                                                                                 |
| ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------- |
| `urls`                         | required | Search results. Greenhouse/Lever/Ashby URLs identify boards; others are ignored. Stale URLs are fine. |
| `freshness_hours`              | `24`     | Only return postings published inside this window.                                                    |
| `roles`                        | —        | Keep titles containing all the words of one term, e.g. `["Product Manager"]`.                         |
| `exclude` / `remote` / `limit` | —        | As elsewhere; `limit` defaults to 50.                                                                 |

**Pay is always looked for, and there is no switch to stop it.** A posting that
states its salary and is reported as stating none is simply wrong, so this is
not a preference. Board listings mostly do not carry pay, so each surviving
posting is opened — though several platforms now hand it over with the board
itself and cost nothing extra: Ashby states compensation as a field,
SmartRecruiters and Greenhouse answer for a whole board in one request, and
Workday's pay comes from the same response its date already needed. Across a
real run of 37 remote QA jobs this took salary coverage from 0 to 17.

The extractor is deliberately strict about what counts as pay: three of those
postings mentioned money that it refused — "$10M Series A", "$42 billion in
consumer credit", "$30M Series A". A looser pattern would have reported a
funding round as a salary.

Every result is `freshness_confidence: "high"` — the timestamp is the ATS's own.
No posting is stored between calls. Each board a run reaches is remembered by
platform, token and name (its own, where the board states one), so it is one
request away next time; `BJS_LEARNED_BOARDS=off` remembers nothing.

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

The platforms below can have their whole board read, so a single stale search
hit reaches everything that company posted today. Some answer in one or two
requests; others state a date only per posting and cost a request each — capped,
so a large board cannot run away. The generated summary counts both. Every row below was
checked against a live board; none of it is inferred from a dataset.

<!-- prettier-ignore-start -->
<!-- platform-table:start -->

_Generated by `npm run docs:platforms` from `src/core/platformFacts.ts`. **29 platforms** whose whole board can be read: 20 in one or two requests, 9 at one request per posting (capped, so a large board cannot run away). None need a key. Every row was checked against a live board._

| Platform | slug | own search | how the board is read | requests | date field | precision | pay | remote |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **ADP** | `adp` | yes | public career-centre API | per board | `postDate` | to the minute | `payGradeRange` | — |
| **Apple** | `apple` | yes | Apple's own careers API: a CSRF token and its cookies, then a paged search | per board | `postDateInGMT` | to the minute | — | `homeOffice` |
| **ApplicantPro** | `applicantpro` | yes | page for the site id, then its feed | per board | `startDateRef` | to the day | `minSalary/maxSalary/payTypeFrame` | `workplaceType` |
| **Ashby** | `ashby` | yes | public board API | per board | `publishedAt` | to the minute | `compensation` | `workplaceType, isRemote` |
| **BambooHR** | `bamboohr` | yes | listing, then a detail call per job | per posting | `datePosted (detail)` | to the day | `compensation` | — |
| **Breezy HR** | `breezy` | yes | public board API | per board | `published_date` | to the minute | `salary` | `location.is_remote` |
| **Dayforce** | `dayforce` | yes | anonymous tenant job feed | per board | `DatePosted` | to the day | `MinHiringRate/MaxHiringRate/HiringRate` | `IsVirtualLocation` |
| **GoHire** | `gohire` | yes | listing, then JSON-LD per job | per posting | `posted_timestamp / datePosted` | to the day | — | — |
| **Greenhouse** | `greenhouse` | yes | public board API | per board | `first_published` | to the minute | — | — |
| **isolved** | `isolved` | yes | sitemap, then JSON-LD per job | per posting | `startDateRef / datePosted` | to the day | `minSalary/maxSalary` | `workplaceType` |
| **JazzHR** | `jazzhr` | yes | listing scrape, then JSON-LD per job | per posting | `datePosted (posting page)` | to the minute | — | — |
| **JobDiva** | `jobdiva` | yes | public XML portal feed | per board | `issuedate` | to the minute | `ratemin/ratemax/rateper` | `onsiteflexibility` |
| **JobScore** | `jobscore` | yes | public board API | per board | `opened_date` | to the day | `formatted_public_compensation` | — |
| **Jobvite** | `jobvite` | yes | JSON-LD, a page fetch per job | per posting | `datePosted` | to the minute | — | — |
| **join.com** | `join` | yes | __NEXT_DATA__ in the page | per board | `createdAt` | to the minute | `salaryAmountFrom/To` | `remoteType, workplaceType` |
| **Lever** | `lever` | yes | public board API | per board | `createdAt` | to the minute | `salaryRange, salaryDescriptionPlain` | — |
| **Oracle HCM** | `oracle` | yes | public recruiting API | per board | `PostedDate` | to the day | — | `WorkplaceTypeCode` |
| **Paylocity** | `paylocity` | yes | JSON embedded in the listing page | per board | `PublishedDate` | to the minute | `posting page ("Salary Description")` | `IsRemote` |
| **Personio** | `personio` | yes | XML feed per board | per board | `createdAt` | to the minute | — | — |
| **Pinpoint** | `pinpoint` | yes | public board API, then a page fetch per job | per posting | `datePosted (posting page)` | to the minute | `compensation_minimum/maximum` | `workplace_type` |
| **Recruitee** | `recruitee` | yes | public offers API | per board | `published_at` | to the minute | `salary.{min,max,period,currency}` | `remote` |
| **Rippling** | `rippling` | yes | board API, then a page fetch per job | per posting | `createdOn (posting page)` | to the minute | — | — |
| **SmartRecruiters** | `smartrecruiters` | yes | public board API | per board | `releasedDate` | to the minute | — | `location.remote` |
| **Teamtailor** | `teamtailor` | yes | RSS feed per career site | per board | `pubDate` | to the minute | — | `remoteStatus` |
| **Trakstar Hire** | `trakstar` | yes | RSS feed per board | per board | `pubDate` | to the day | — | — |
| **UKG / UltiPro** | `ultipro` | yes | POST board view | per board | `PostedDate` | to the minute | `PayRange` | — |
| **Workable** | `workable` | yes | public widget API | per board | `published_on` | to the day | — | `telecommuting` |
| **Workday** | `workday` | yes | POST board API, then a detail call per job | per posting | `startDate (detail)` | to the day | — | `remoteType (detail)` |
| **Zoho Recruit** | `zoho` | yes | Careers HTML list, then a detail page per dated job | per posting | `Date_Opened (detail)` | to the day | — | `Remote_Job` |

**Endpoints**

| Platform | endpoint |
| --- | --- |
| ADP | `workforcenow.adp.com/.../staffing/v1/job-requisitions` |
| Apple | `jobs.apple.com/api/v1/search (POST, newest first)` |
| ApplicantPro | `<token>.applicantpro.com/core/jobs/<siteId>?getParams=…` |
| Ashby | `api.ashbyhq.com/posting-api/job-board/<token>` |
| BambooHR | `<token>.bamboohr.com/careers/list + /careers/<id>/detail` |
| Breezy HR | `<token>.breezy.hr/json` |
| Dayforce | `www.dayforcehcm.com/api/<tenant>/V1/JobFeeds` |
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
| Zoho Recruit | `<token>.zohorecruit.com/jobs/Careers (+ /jobs/careers/<id>/…)` |

**Things that would be guessed wrong**

- **Apple** — One employer, not a platform, and the only route to roughly six thousand roles: Apple publishes no schema.org markup even on a job page, and its listing renders entirely from JavaScript. The token comes back as a header on the request that sets the session cookie, and the search needs both.
- **ApplicantPro** — An isolved product, sharing its field names. Omitting `getParams` returns a PHP error, not a 400.
- **BambooHR** — The listing dates nothing; the detail endpoint dates everything. `isRemote` is null on every posting seen and is not read.
- **Dayforce** — `DatePosted` has no offset or documented timezone, so only its calendar day is retained. Anonymous feed access is tenant-configurable; numeric pay fields do not state a currency.
- **JazzHR** — The public dataset records 0% of 145,000 postings as dated; every posting page states one.
- **JobDiva** — The finest timestamp here — to the minute. `onsiteflexibility` is a share of flexibility, not of attendance: 100 is fully remote.
- **JobScore** — The field is `opened_date`, not the `posted_at` that was guessed at first.
- **Lever** — Pay also hides in a titled `lists[]` section.
- **Paylocity** — The token is a UUID; the readable name in the URL is decorative. The board carries neither pay nor an employer name — Description is truncated to ~110 characters and the token is not readable — so both are read from the posting page.
- **Pinpoint** — The board states no date at all, only `deadline_at`. `compensation_visible: false` is honoured.
- **Recruitee** — The only platform here that states currency as its own field. `created_at` can be days earlier.
- **SmartRecruiters** — `compensation` appears on 14–16% but its shape is unverified, so it is not read.
- **Teamtailor** — The sibling `/jobs.json` drops `remoteStatus` and the structured locations.
- **Trakstar Hire** — Formerly Recruiterbox; its feeds still link the old domain.
- **Workable** — Repeats a job once per location under one `shortcode`; rows are collapsed.
- **Workday** — The listing says only "Posted 30+ Days Ago"; the exact date needs the detail endpoint.
- **Zoho Recruit** — The Careers page embeds every open role in `input#jobs` but no dates; `Date_Opened` is only on the detail page. Dates are fetched only for role matches so a portal sweep stays cheap.

<!-- platform-table:end -->
<!-- prettier-ignore-end -->

**Searched but not expandable.** A further hundred-odd platforms are searched
by domain and read posting-by-posting through `verify_jobs`, which parses the
schema.org `JobPosting` block Google requires of any indexed ATS page. A hit
there yields that posting, dated and complete — what is lost is the rest of the
board, not the job. CareerPlug is a clean example: no board feed could be found,
but a posting page reads end to end.

Public `notion.site` job documents are included in these delegated searches,
matching briansjobsearch.com. They are discovered through the host's ordinary
web search rather than Notion's authenticated API, which cannot search across
unrelated public workspaces. Notion pages commonly provide no trustworthy
posting date, so undated results remain `posted_at: null` with low freshness
confidence instead of inheriting the search engine's crawl date.

**Rejected on evidence, not assumption.** These publish no usable date, so they
can be found but never ranked as new:

| Platform           | why                                                                         |
| ------------------ | --------------------------------------------------------------------------- |
| iCIMS              | 283,884 postings carry no date, pay or remote field at all                  |
| Paycom             | 14% of postings share one date — a backfill artifact — and pages carry none |
| Paycor             | no date on the listing, none on any job page, no JSON-LD                    |
| Betterteam         | `salary` and `is_remote` on 53%, no date                                    |
| Cornerstone (csod) | API returns 401                                                             |
| Freshteam          | discontinued — DNS resolves, connections refuse, freshteam.com 502s         |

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

| TTL                         | requests |   vs no cache | worst-case blind spot     |
| --------------------------- | -------: | ------------: | ------------------------- |
| none (before)               |       36 |             — | none                      |
| coalescing only _(default)_ |       22 | **39% fewer** | **none**                  |
| 30s                         |       15 |     58% fewer | 1.6% on the busiest board |
| 5m                          |       15 |     58% fewer | 15% on the busiest board  |
| 30m                         |       15 |     58% fewer | 61% on the busiest board  |

**A longer TTL buys nothing.** 30s, 5m and 30m all reach 15 requests, because
the duplication is all within seconds of itself. Past 30s the risk grows and the
benefit does not, so anything longer is pure downside.

The blind spot is the chance a board gains a posting during the TTL, from
measured rates across 8,021 boards (mean 0.24 postings/day, busiest 45.2). At
30s a typical board is at 0.008%; the busiest is at 1.6%.

This HTTP request cache writes nothing to disk and does not survive the process.
The separate whole-board posting cache has the same process-only lifetime.
Failed HTTP responses are
never retained: caching a 429 would turn one bad moment into minutes of them.

**Is it better than the site?** `npm run compare <oracle.json>` takes the site's
own results as ground truth, expands the same employers through their board APIs
and measures both sides. Over 19 employer boards in a 168-hour window:

|                    |    site |    mcp |
| ------------------ | ------: | -----: |
| postings surfaced  |      21 |    470 |
| still live         |       9 |     42 |
| inside the window  |       2 |     42 |
| dead-link rate     | **43%** | **0%** |
| found only by this |       0 | **40** |

Read it carefully: the site _discovered those employers_, across platforms this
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

| Parameter         | Default  | Notes                                                                         |
| ----------------- | -------- | ----------------------------------------------------------------------------- |
| `urls`            | required | Up to 100. Strings, or `{url, title, snippet}` to pass search hints through.  |
| `freshness_hours` | `24`     | Drop postings published outside the window. `0` skips it.                     |
| `drop_undated`    | `false`  | Drop postings whose date could not be established, rather than flagging them. |
| `require_live`    | `true`   | Confirm each posting is still open.                                           |
| `exclude`         | —        | Terms or companies to filter out.                                             |
| `limit`           | `25`     | Maximum to return.                                                            |

Returns `{ jobs, rejected, warnings, meta }`. Everything discarded appears in
`rejected` **with a reason** — "the posting is closed", "posted before the 24h
window", "not live: redirected to …" — so the assistant can say _"3 of those are
already filled"_ rather than silently dropping them.

Its posted dates beat any search engine's recency filter. An engine's "past 24
hours" is a guess about when it crawled the page; `first_published` is when the
job actually went up.

#### The freshness gap in this path

`plan_search` + `verify_jobs` handles _what is real_ better than anything else
here, but it inherits one weakness: most host web-search tools have **no recency
filter**. They will happily return a posting from three weeks ago.

`verify_jobs` then does the right thing — drops it as outside the window — but if
the whole result set is old, almost nothing survives. In a measured run of 21
URLs from a real host search: 5 already dead, 9 outside the 24-hour window, 1
verified. The survivors skew toward _undated_ postings, because a posting with a
real ATS timestamp can be proved stale while an undated one is kept and flagged.

So if you see lots of stale rejections and few high-confidence results, the fix
is upstream: use a search with a date filter, or widen `freshness_hours` and let
the verified ATS dates do the ranking. `find_jobs` with a real backend does not
have this problem, because it passes the engine's own recency filter.

### `find_jobs`

Runs the whole pipeline: fan out one targeted search per ATS, read the two
cross-company platform indexes (SmartRecruiters and Workable, one request each
for every company on them), sweep the shipped catalog's boards, enrich each hit
from the platform's own API where one exists, dedupe, filter by freshness, then
verify every apply link still resolves.

The index and catalog legs are what make this work without a search engine
answering. Reading the indexes first is measured, not assumed: `npm run
bench:order` over ten seeded trials put a run at 178 jobs with a first result at
2.2s, against 126 and 4.0s for the catalog alone. `use_catalog: false` turns
both legs off and reproduces a search-only run. Both legs run on a clock, since
they run inside the caller's deadline: `catalog_budget_ms` (default 12000) and
`vendor_budget_ms` (default 8000). Each budget bounds two things — whether the
next request is started, and a request already in flight (its retries, its
backoff waits and its body included), which is the only thing that bounds an
endpoint that has stopped answering. Each reports whether it finished —
`meta.catalog.exhausted` and `meta.vendor.exhausted` — because "we read a
sample" and "there are no jobs" are very different statements. Pass
`full_sweep: true` to start the same hour-long background sweep that
`plan_search` starts by default (and skip the 12s catalog sample).

| Parameter         | Default            | Notes                                                                                                          |
| ----------------- | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `roles`           | required           | Titles to search. Each is searched separately across every source.                                             |
| `full_sweep`      | `false`            | Pass `true` to start an exhaustive background sweep; poll `sweep_results`.                                     |
| `use_catalog`     | `true`             | Set `false` for search-only (no catalog or vendor indexes). On `plan_search`, also disables the default sweep. |
| `keywords`        | —                  | Skills or domain terms. Two or three at most; each one narrows results.                                        |
| `location`        | —                  | Plain term, e.g. `"United States"`, `"London"`.                                                                |
| `remote`          | include            | Set `false` to exclude remote-focused results.                                                                 |
| `freshness_hours` | `24`               | The window this tool is built around.                                                                          |
| `seniority`       | —                  | `intern`…`director`.                                                                                           |
| `sources`         | all non-aggregator | Subset of ATS slugs; see `list_sources`.                                                                       |
| `exclude`         | —                  | Terms or companies to filter out.                                                                              |
| `limit`           | `25`               | Capped at 50.                                                                                                  |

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
  "jobs": [/* straight from verify_jobs or expand_boards, unchanged */],
  "title": "QA / SDET — Remote US",
  "window": "168",
  "query": "QA roles, remote US, past 7 days",
}
```

| Parameter       | Default                          | Notes                                                                                                                                            |
| --------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jobs`          | —                                | Pass through what the other tools returned. This renders what it is given, so anything invented here reaches the reader looking authoritative.   |
| `title`         | —                                | Heads the report.                                                                                                                                |
| `window`        | narrowest with jobs              | **Set this to the window the search used.** The page filters client-side and defaults to 24h, so a 7-day search rendered without it opens empty. |
| `query`         | —                                | The search, echoed back for context.                                                                                                             |
| `path`          | timestamped file in the temp dir | Timestamped so a second run never overwrites a report still open.                                                                                |
| `open`          | `true`                           | Opens in the desktop's default browser.                                                                                                          |
| `allow_partial` | `false`                          | Render even though a catalog sweep is still running. Refused by default — see below.                                                             |

Opening is **best-effort by design**. An MCP server can run in a container, in
CI, or over SSH, where there is no browser and nobody watching; on Linux without
`DISPLAY` or `WAYLAND_DISPLAY` it does not even try, since `xdg-open` would exit
0 having done nothing. The file is on disk before any of this is attempted, so a
failure to open costs nothing — the tool still succeeds and returns `opened:
false` with the reason. Give the user the path either way.

**A report is refused while a sweep is still running.** An exhaustive sweep
takes about an hour, and a report rendered a quarter of the way through looks
exactly like a finished one: same layout, same confident list, nothing on the
page saying that most of the catalog went unread — and its postings have not
been through the sweep's salary pass, which runs after the board loop. The
refusal states the coverage. Passing `allow_partial: true` renders anyway and
stamps that coverage on the page, which is what to do when the user has asked
for a report before the sweep finishes.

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
pages are the one sanctioned way in, and the Wellfound leg reads them:

```
/role/r/<role>              the remote list
/role/l/<role>/<location>   the located list
```

Two things make this less simple than it looks. Seniority is not part of a role
slug — `senior-qa-engineer` is not a page, `qa-engineer` is. And an unrecognised
slug **does not 404**: `/role/r/nonsense-role-xyz` returns 200 with 51 unrelated
jobs, so every result is filtered against the requested titles before being
returned. Without that a typo yields a page of noise that looks like results.

The browse page carries no trustworthy timestamp, so the leg reads each posting
before returning it, where Wellfound emits a proper schema.org `JobPosting` with
`datePosted` and `baseSalary`.

This runs by itself. `find_jobs` and every sweep include the Wellfound leg, so
there is no separate step to call; `discover_wellfound` remains callable for a
Wellfound-only run, but it is hidden from the default tool list because running
it alongside a sweep crawls the same pages twice and earns a 429 for both.

**Wellfound rate-limits hard.** A burst of about ninety requests earned a 429 on
every subsequent call, including postings that had read perfectly a minute
earlier. Discovery is paced and stops the moment it is refused. When `verify_jobs`
reports the host blocked a request, those postings are _not_ gone — wait and
retry rather than recording them as dead.

### `bjs report` (CLI)

```bash
bjs find --roles "QA Engineer" --json > jobs.json
bjs report --in jobs.json --out report.html --title "QA jobs, remote"
```

| Flag                  | Notes                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------- |
| `--in`                | A `find`/`verify`/`expand` JSON result. Reads stdin when omitted.                      |
| `--out`               | Output path. Default `report.html`.                                                    |
| `--title` / `--query` | Heading and the search echoed back.                                                    |
| `--sponsors`          | JSON array of `{campaign, weight, copy, linktext, url}`, rotated by weight.            |
| `--window`            | Range to open on: `24`, `48`, `72`, `168`, `all`… Defaults to the narrowest with jobs. |

The window picker sits in the results heading — _QA - Past 72 Hours (3)_ —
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

### Sponsors

The sponsor slot takes the same shape the site uses — a weighted rotation, one
shown per load, marked `rel="sponsored"`. Passing `--sponsors` is all it needs.

A report loads nothing from the network. It carries no analytics beacon and no
third-party script of any kind, so opening one — or sending the file to someone
else — makes no outbound request at all.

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

| Variable                    | Default             | Purpose                                                                                                                                                                                                            |
| --------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BJS_BOARD_CACHE_MAX_BYTES` | `268435456` (256MB) | Bound on the postings kept from boards already read. Bytes, not entries: entries run from a hundred bytes to a megabyte, and a count bound let an exhaustive sweep exhaust the heap before the bound engaged.      |
| `BJS_CACHE_TTL_MS`          | `0`                 | Reuse board responses within a run. `0` fetches fresh.                                                                                                                                                             |
| `BJS_LOG_LEVEL`             | `info`              | `silent`, `error`, `warn`, `info`, `debug`. Logs go to stderr only.                                                                                                                                                |
| `BJS_USER_AGENT`            | project UA          | Override the outbound user agent.                                                                                                                                                                                  |
| `BJS_HOST_MAX_CONCURRENT`   | `16`                | Most requests in flight to one host. Each host starts here, halves on an HTTP 429, and earns slots back on sustained success.                                                                                      |
| `BJS_HOST_MIN_CONCURRENT`   | `2`                 | The floor that halving stops at.                                                                                                                                                                                   |
| `BJS_HOST_COOLOFF_MS`       | `1500`              | How long a host that answered 429 is left alone, doubling per consecutive refusal up to `BJS_HOST_COOLOFF_MAX_MS`.                                                                                                 |
| `BJS_HOST_COOLOFF_MAX_MS`   | `60000`             | Ceiling on that wait.                                                                                                                                                                                              |
| `BJS_HOST_MAX_WAIT_MS`      | `10000`             | The longest a request waits out a cooloff before giving up on it. Past this it is reported as throttled and the sweep moves on, rather than holding a slot.                                                        |
| `BJS_SWEEP_RETRY_PAUSE_MS`  | `60000`             | The pause before an exhaustive sweep reads its refused boards again, multiplied by the round (two rounds). `0` retries without pausing.                                                                            |
| `BJS_POOL_RECYCLE_ORIGINS`  | `1000`              | Distinct hosts held before connection pools are recycled. Node keeps a pool per origin and never evicts an idle one; a sweep reads tens of thousands of per-employer hostnames, which grew the heap ~15KB a board. |
| `BJS_POOL_RECYCLE`          | —                   | `off` disables pool recycling. It is already skipped when a dispatcher was installed before this server's first request, so an application's proxy or TLS configuration is never replaced.                         |
| `BJS_MCP_STDIO`             | unset               | Set automatically by the MCP server. While `1`, `find_jobs` cannot use Chrome CDP or OpenSERP (browser search); use `plan_search` or an API backend. `render_report` may still open the HTML report.               |

`find_jobs` has its own backend settings, which nothing else needs — see
[docs/search-backends.md](docs/search-backends.md).

**On the per-host limits.** A sweep reads four boards of a page at once and runs
eight pages at once, so a slice made of one platform can aim thirty-two
concurrent reads at a single ATS — measured at 400 requests a second against one
host on a `sources: ["greenhouse"]` sweep. The limit is per host and adaptive
because one fixed number is wrong in both directions: Greenhouse took those
thirty-two without a single refusal, while smaller vendors refused boards at a
fraction of it. A platform that refuses us is backed off within a couple of
responses; one that does not is left alone. Boards refused this way are reported
in `sweep_results` under `meta.throttled`, per platform, because a sweep that
tripped a limit has _sampled_ that platform rather than read it.

Backing off hard is right; blocking on it is not. Consecutive refusals double
the wait toward a minute, and a sweep holds several slots per host — so one
platform having a bad day would take workers out of a run that has the rest of
the catalog to read. Past `BJS_HOST_MAX_WAIT_MS` a request stops waiting and is
reported as throttled instead, and a refusal long after the previous cooloff
expired starts the backoff again rather than continuing an old burst.

After the main pass, an exhaustive sweep retries rate-limited boards one page
at a time. It waits for `BJS_SWEEP_RETRY_PAUSE_MS` before the first retry and
twice that long before a second try for boards still rate-limited. For each
platform, `meta.throttle_recovered` counts boards that answered on retry and
`meta.throttled` counts boards still rate-limited. Budgeted sweeps skip retries.

Recruitee and Personio use a separate subdomain for each board. Boards under
the same service domain share a cooldown and concurrency limit, so a refusal
from one board slows requests to the others.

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
manufacture a number it could not measure.

That harness exercises `find_jobs`, so it is the one part of this repo that
wants a [search backend](docs/search-backends.md). The pipeline the server is
built around does not.

Unit tests for the deduper, freshness filter, and liveness check:

```bash
npm test
```

## Distribution and security

- [CHANGELOG.md](CHANGELOG.md) — release notes
- [SECURITY.md](SECURITY.md) — vulnerability reporting and local threat model
- [server.json](server.json) — metadata for future npm and MCP Registry distribution
- [docs/tier2-hosted-server.md](docs/tier2-hosted-server.md) — historical hosted-service proposal (cancelled)
- [docs/oauth-scopes.md](docs/oauth-scopes.md) — historical OAuth scope sketch
- [docs/data-retention.md](docs/data-retention.md) — what the server stores and for how long
- [CONTRIBUTING.md](CONTRIBUTING.md) — how to contribute and maintainer release steps

## Limitations

- **`find_jobs` needs a search backend; the delegated pipeline needs nothing.**
  `plan_search` + `expand_boards` + `verify_jobs` runs on your assistant's own
  web search and is the intended path. `find_jobs` searches server-side instead,
  so it needs a backend configured; without one it falls back to scraping HTML
  endpoints, which get challenged under load, and those runs return partial
  results with a warning explaining the gap rather than failing.
- **Freshness is only as good as the timestamp.** The generated platform table
  lists authoritative fields and whether they are precise to the minute or day. Everywhere else
  it is schema.org markup on the posting page, or nothing at all — and the tool
  says which, per job.
- **Coverage is a sample, not an index.** Each search returns a page of results,
  not every matching posting. This finds fresh jobs; it does not enumerate them.
- **Sweeps are admitted, not queued.** At most two run at once, and at most three
  may start in quick succession, one more each minute after that (`BJS_SWEEP_START_BURST`),
  whichever tool starts them. A refused `plan_search` still returns its plan, with the reason.
- **Local disk use is limited and configurable.** Sweep handles live in process
  memory and expire after 24 hours (`BJS_SWEEP_TTL_MS`). `render_report` writes
  HTML under `BJS_REPORT_DIR` (default: a `briansjobsearch-reports` folder in system temp). Learned board tokens append
  to `BJS_LEARNED_BOARDS` unless set to `off`; `BJS_FAMILY_MEMORY` independently
  controls local associations between boards and searched role families. These
  files can reveal search interests. There are no server accounts, and the
  search tools take role parameters rather than your resume. Generated HTML reports load nothing
  from the network.
- **Not in v1:** application tracking, saved searches, monitoring, alerts, or a
  hosted server.

## Credit

The methodology is Brian Batt's, built during a layoff in February 2023 and given
away free at [briansjobsearch.com](https://briansjobsearch.com). This project
packages it for AI assistants; the site is the original and the authority.
This repository is the canonical MCP implementation. The intended official
Registry identity is `io.github.elearningplugins/briansjobsearch-mcp`; public
npm and Registry distribution remain deferred until their release gates are met.

## License

**MIT code; CC-BY-4.0 compiled catalog.** Code remains under [LICENSE](LICENSE).
Brian Batt's copyright and database rights, where applicable, in the catalog's
selection, arrangement, and original annotations are under
[data/catalog/LICENSE](data/catalog/LICENSE). Package metadata uses
`MIT AND CC-BY-4.0` because the package ships both components.
Upstream material retains its MIT permissions and required
[third-party notices](THIRD_PARTY_NOTICES.md). Individual public board identities
and independently obtained URLs are not made proprietary by this license.

Preserve the required license and attribution notices when redistributing
licensed material. Suggested catalog credit is “Board catalog derived from
Brian's Job Search MCP by Brian Batt,” with links to this repository,
[briansjobsearch.com](https://briansjobsearch.com), and CC-BY-4.0, plus an
indication of changes. Derivatives are encouraged to preserve [NOTICE](NOTICE);
it does not add conditions to the MIT license.

The MIT License does not grant rights to the "Brian's Job Search" name, logo,
or branding. See [TRADEMARKS.md](TRADEMARKS.md) for permitted trademark uses.

### The shipped catalog

`data/catalog/boards-v1.json.gz` is built from these sources, each named in
the file's own `source_dataset` field. The first three are MIT licensed;
Common Crawl's index is used under its [Terms of Use](https://commoncrawl.org/terms-of-use):

| Source                                                                                        | What it contributes                                 |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [Invicto69 Jobs-Dataset bucket](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket) | company profiles, which supply industry and country |
| [kalil0321/ats-scrapers](https://github.com/kalil0321/ats-scrapers)                           | per-platform board lists, regenerated by their CI   |
| [colophon-group/jobseek](https://github.com/colophon-group/jobseek)                           | `boards.csv`, named from its `companies.csv`        |
| [Common Crawl](https://commoncrawl.org) URL index                                             | board URLs on ATS hosts, each checked to answer     |

Boards learned by a run are merged in on top; `data/contributions/` records
which, so an addition can be traced to the run that found it.

The catalog holds **boards, never postings** — a company and its ATS token, and
nothing about any job. Every posting and every timestamp is read live from the
ATS at request time, so nothing here redistributes job content.

> The export script fetches the parquet from a Hugging Face _bucket_ path,
> which serves the file but carries no dataset card. The card, and the MIT
> licence, live at the dataset link above.
