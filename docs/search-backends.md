# Search backends for `find_jobs`

**You almost certainly do not need this.**

The normal way to run this server needs no API key and no browser: your
assistant does the searching with its own web search, `expand_boards` reads the
ATS boards directly, and `verify_jobs` reads the postings. Every one of those
ATS endpoints is public and keyless. See the README.

This file documents the backends for `find_jobs`, the one tool that searches
*server-side*. It exists for hosts with no web search of their own, and for
local testing. Configuring it is optional and always has been.

`find_jobs` picks a discovery backend automatically, best first. The three
local backends (SearXNG, OpenSERP and Chrome) are used only when you configure
them, by setting their endpoint variable or naming them in `BJS_SEARCH_PROVIDER`.
A plain search never probes default ports, so it cannot attach to a debug
browser or dev server that happens to be listening.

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

Set `BJS_SEARXNG_ENDPOINT` (for example `http://127.0.0.1:8080`) to use it, and `BJS_SEARXNG_ENGINES`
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
with `BJS_OPENSERP_ENDPOINT`, for example `http://127.0.0.1:7000` (it may bind `:7070` instead).

Its Google engine is the one worth having, and it is also the one most likely to
hit a CAPTCHA from a cookieless headless profile on a flagged IP; OpenSERP
supports proxies and non-headless mode in `config.yaml` for that. Note that its
`date` filter is a calendar-day range, so freshness filtering here is coarse —
harmless, because the authoritative ATS timestamps are what actually decide.

**4. A local Chrome over the DevTools Protocol.** Start any Chrome with a
debugging port, set `BJS_CDP_ENDPOINT=http://127.0.0.1:9333` (or
`BJS_SEARCH_PROVIDER=chrome`), and the server drives it:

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

### MCP stdio server

The MCP entrypoint sets `BJS_MCP_STDIO=1` at startup. In that mode **browser-based
search is disabled entirely** — neither Chrome CDP (`:9333` dev session) nor
OpenSERP will be used, even if you set `BJS_SEARCH_PROVIDER=chrome` or
`openserp` in the MCP host config. `render_report` may still open a local HTML
file in the browser; that is separate from search.

Use the delegated pipeline (`plan_search` → your web search → `expand_boards` →
`verify_jobs`), or configure an API/metasearch backend for `find_jobs`
(`BRAVE_API_KEY`, `SERPER_API_KEY`, or a self-hosted SearXNG instance).

Note that Chrome 150 refuses `--remote-debugging-port` on your default profile
directory (a hardening change since Chrome 136), so the browser backend needs a
separate `--user-data-dir`.

Whatever the backend, a hit is discarded unless it actually lives on the ATS its
query targeted. Engines sometimes ignore a `site:` operator and answer with
something unrelated — a Bing query for `site:greenhouse.io` came back with
Spanish health news — and without that guard the junk would surface as generic
web results.

