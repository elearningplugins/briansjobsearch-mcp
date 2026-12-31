# Changelog

## 0.5.5

### Patch Changes

- [#283](https://github.com/elearningplugins/briansjobsearch-mcp/pull/283) [`6f157b2`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/6f157b2704511674f151f5537c285033349da92e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Sweeps no longer read a board first just because it carried the role more than a quarter ago. A board that keeps matching stays at the front, and older records are dropped from the memory file when it is next rewritten.

- [#277](https://github.com/elearningplugins/briansjobsearch-mcp/pull/277) [`c7b10ba`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/c7b10ba2ca3aa48d9127a88fcf134816d1f7d9bd) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Gem is now a fully readable platform. `expand_boards` reads whole Gem boards through Gem's public job board API, and a company name can now be matched to a Gem board. `verify_jobs` takes a Gem posting's publish time, place and remote, hybrid or on-site status from that API and the employer's name from the board page, instead of using the job title as the company. A Gem posting the API no longer has is rejected as closed, even though its page still loads.

- [#287](https://github.com/elearningplugins/briansjobsearch-mcp/pull/287) [`fe52278`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/fe52278c2a5452a5516d227236a1cb56b179be07) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A 429's `Retry-After` header, in seconds or as a date, now sets how long a host is left alone (up to 10 minutes, `BJS_HOST_RETRY_AFTER_MAX_MS`), and a later refusal never shortens a pause already set. When the pause is longer than a request will wait, the board is deferred to the sweep's retry rounds straight away instead of retrying early, and those rounds take refused boards platform by platform in turn.

- [#289](https://github.com/elearningplugins/briansjobsearch-mcp/pull/289) [`22fcb0d`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/22fcb0d5c30278901d22eeb9c16b5b703698af54) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The board list gains 608 boards from open-jobs' final board list (CC0), 438 of them on UKG, each checked to answer. The weekly refresh checks the rest of that list, about 1,600 boards, mostly Workable, a batch per run. A platform that answers 429 during a refresh is now left alone for the rest of that run instead of having each remaining board fail at once.

- [#284](https://github.com/elearningplugins/briansjobsearch-mcp/pull/284) [`15b9d86`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/15b9d860ff876b9c56da83a8bef225ed98c13d4f) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Six placeholder boards (Greenhouse's Democorp demo board and five test tokens on SmartRecruiters and JOIN) are gone from the shipped board list, and test boards left in a local learned-boards file by earlier test runs are no longer read on sweeps.

- [#276](https://github.com/elearningplugins/briansjobsearch-mcp/pull/276) [`194b341`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/194b341155da675f8a13e8e8fb0acc0b978e6ca7) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A link that leads to a site page such as "Contact Us", "Sign In", "Careers" or "Page not found" is no longer returned as a confirmed job. `verify_jobs` and `find_jobs` keep the search's title, mark the link unconfirmed, and say which page it led to.

- [#285](https://github.com/elearningplugins/briansjobsearch-mcp/pull/285) [`78e481c`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/78e481c523fb20fbdad47a163bf2bfdcf10c505a) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `sweep_results` takes `summary_only: true` for a progress check that returns counts and a suggested next poll instead of jobs, warnings and the filter contract, and leaves the caller's cursor and revision unchanged. Polling instructions now use it between detailed reads.

- [#286](https://github.com/elearningplugins/briansjobsearch-mcp/pull/286) [`94c8f10`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/94c8f10cc489672a8f2870020cb0765154d034cf) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Zoho postings are dated from the Careers list's own `Date_Opened` when the portal lists one, so their large detail pages are opened only for postings the list leaves undated, and the 40-page cap is spent only on those. An impossible day such as February 30 is rejected on both the list and the detail page, which then answers instead.

## 0.5.4

### Patch Changes

- [#269](https://github.com/elearningplugins/briansjobsearch-mcp/pull/269) [`e2eb224`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e2eb22489bd8a55ccf85a2299ec1b39c4bae0be1) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Sweeps send far fewer requests to Workable and GoHire, the two platforms that rate-limited a tester's sweep. Workable's cross-company search is now asked only for postings inside the sweep's own date window (its last day, week or month), where it used to page through every posting it ranked by relevance; a 24-hour search for "qa manager" drops from 242 results to 5. A full sweep now downloads GoHire's one list of every job it hosts and skips GoHire boards whose company lists no job with a matching title, and says how many it skipped; a board is placed by its full address or, failing that, by its company name when no other GoHire board in the whole list shares it, whatever the sweep's country or industry filter, and a board the list cannot place is still read. GoHire boards stored under their full address are read in one request instead of two, and the weekly board refresh learns that address for the others from GitHub's servers, a batch at a time. The 130 GoHire boards listed under both their code and their full address are now listed once (200,190 to 200,050 boards).
  
  `bjs sweep` without `--all` now reads for 60 seconds instead of 12, since a terminal has no host deadline, and also checks GoHire's job list. `find_jobs` keeps its 12-second sample. The job-list download stops when the sweep is cancelled, gives up after 15 seconds, and its time counts against a sweep's budget. A learned GoHire code is no longer added back beside the full address the list ships, and a full address learned after its code replaces the code straight away.

- [#267](https://github.com/elearningplugins/briansjobsearch-mcp/pull/267) [`5c46d41`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/5c46d412ce878365fae9fe2285bf117088b8cc58) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Looking up a company by name now uses boards the company dataset pairs with that name on platforms the lookup cannot probe, such as Workday and UltiPro, instead of trying guessed addresses on Greenhouse, Lever, Ashby, Workable, BambooHR and Zoho first. "Guidehouse" used to land on an empty guessed Workable board; it now reads its Workday board. Boards the list holds on the probeable platforms are still checked, so a company on both is read on both. Such a board is used only when its listed name is the company's own: the list folds accents, so "Dürr Group" is not handed Dörr Group's board. A listed board whose address is the name's first word is still checked beside them, and kept when the board's own name confirms it.
  
  The same name check now applies to listed boards on the probeable platforms, so "Cubic" no longer takes Cubic³'s Ashby board. When the boards taken for one name disagree on industry or country, as "AD Solutions" does for a German biogas firm and a US office supplier, or "Ably" does for a UK Greenhouse board and a South Korean SmartRecruiters one, every board is still expanded and `expand_boards` warns that they may be different employers, naming each so the right one can be passed in `boards`.

- [#268](https://github.com/elearningplugins/briansjobsearch-mcp/pull/268) [`04f3968`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/04f3968c18a32f442d70c8ffb2ca9372317d9ad7) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A sweep can now list the boards it had no full read of, with the reason for each: could not be read, read only in part, still refused with HTTP 429, or never asked. Its warnings only counted them and were cut off on a large sweep. `render_report` with the sweep's `sweep_id` saves them as a CSV beside the report, with each board's platform, token, company name and link, or run `bjs sweep --skipped boards.csv` on the command line. `sweep_results` reports the count as `meta.boards_skipped` and says how to save them, and stays read-only. Boards never asked because their host could not be confirmed public are listed too, and now count against the catalog leg's coverage, so a sweep where every board was rejected reports the leg as failed rather than complete, and the `bjs sweep` and `bjs find` summaries no longer count them as read. A cancelled sweep's list covers the boards it reached and says so; a sweep that ended before keeping a list says it has none rather than that nothing was skipped. Boards waiting for a rate-limit retry stay on the list while the retry runs, so cancelling then keeps them.

- [#270](https://github.com/elearningplugins/briansjobsearch-mcp/pull/270) [`3d56f85`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/3d56f858ee4fabc965db46b080642fb482da6b93) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `render_report` now tells the assistant to give the user the skipped-boards CSV's path along with the report's, so the list is not saved where nobody hears about it.

## 0.5.3

### Patch Changes

- [#264](https://github.com/elearningplugins/briansjobsearch-mcp/pull/264) [`02fb103`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/02fb103ec8a23df96f4d72e8a7c2029e1464d6da) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The shipped board list no longer holds the same board twice in different capitals, such as Workday's `adtran.wd3/adtran` and `adtran.wd3/ADTRAN`: 1,393 such rows are removed (198,575 to 197,182 boards), mostly Workday and SmartRecruiters, so sweeps stop reading those boards twice. Where the two rows differed, the kept row takes the other's name, industry or country if its own was blank. The board refresh now matches boards in any capitals too, so a registry that recases its tokens no longer adds boards the list already has.

## 0.5.2

### Patch Changes

- [#261](https://github.com/elearningplugins/briansjobsearch-mcp/pull/261) [`45d2153`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/45d21536ee02fb1cfdd7c3d89b9c26318b697b4c) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The README now opens with what the server is for, finding jobs that Google, LinkedIn and Indeed haven't found yet, and installs from npm: one `npx -y briansjobsearch-mcp@latest` line for Claude Code, Claude Desktop, Cursor and other clients, and `npm install -g briansjobsearch-mcp` for the `bjs` command line. Cloning and building moved to a "Build from source" section for people changing the code. The npm package has a clearer description and search keywords (`mcp`, `mcp-server`, `job-search`, `greenhouse`, `lever`, `ashby`, `workday` and others), so it can be found on npm. The opening no longer promises checked apply links or says Google's date filter goes by crawl date, and the first CLI example drops undated postings so it lists only roles it can date to the last seven days.

- [#260](https://github.com/elearningplugins/briansjobsearch-mcp/pull/260) [`71a226e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/71a226e46b156eb4f5b566f8ca201a55e48ee541) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The built-in list of job-title words now ships one word per line instead of as a single 85,000-character line, which package scanners such as Socket can flag as obfuscated code. The words are unchanged.

## 0.5.1

### Patch Changes

- [#257](https://github.com/elearningplugins/briansjobsearch-mcp/pull/257) [`c30fe21`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/c30fe21e0253b92ceca8746033cfb50b9133e0e7) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `render_report` renders a whole sweep from its `sweep_id` alone, straight from memory and at the sweep's own window, so a large sweep no longer has to be resent in one call that can close the connection. A finished sweep now says to call `verify_jobs` with its own `freshness_hours`, since the 24-hour default rejected most of a week-long sweep, and to report the whole sweep by id. Starting or offering a sweep says roughly how long it takes. During the pay pass, progress says no more jobs will be added and the jobs can be used now, and the board count reads "attempted" because some boards cannot be read. A sweep plan no longer tells the assistant to run a catalog step or to stop at 25 jobs. The server now starts a sweep right away when the user asks for one or for every job. The README no longer claims JazzHR dates are to the minute (they are to the day) or that unchecked links are marked.

- [#256](https://github.com/elearningplugins/briansjobsearch-mcp/pull/256) [`4ce7d71`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/4ce7d714d710a9f76ad771fbd072a4941872ed7e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - isolved boards return their jobs again: they are read through the ApplicantPro feed they share, with titles, posting days and pay, instead of a sitemap that gave every posting an empty title so none could match. UltiPro boards that exist only on recruiting.ultipro.com are now read there, and boards with more than 100 postings are read to the end. Board links no longer turn a locale or routing segment into a company (`ats.rippling.com/en-GB/<company>`, `jobs.jobvite.com/careers/<company>`, SmartRecruiters one-click links), placeholders such as `{slug}` and `...` are not boards, and the Hacker News and Bluesky board finders accept a SmartRecruiters name only when it lists a posting.

- [#259](https://github.com/elearningplugins/briansjobsearch-mcp/pull/259) [`aa02a88`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/aa02a88be3b1e39dcb9693372ff1b7f2bb688d1d) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A sweep with a `location`, or a `catalog_country` when no location is given, now leaves out jobs stated to be in another country, as `find_jobs` already did; a US sweep no longer opens with jobs in Bengaluru and Vietnam. Jobs with no location, or remote with no country, are kept, and the sweep says how many it left out. A location that names no place, such as "Remote", filters by the country instead, and "Remote, US" filters by the US. US places such as "Chicago, Chicago, IL", "US, Boston, MA" and "Remote (United States | Canada)" are no longer read as abroad, while "Calgary, AB, CA" and "Poland | Remote" still are. The filter contract lists `location` as applied.

- [#255](https://github.com/elearningplugins/briansjobsearch-mcp/pull/255) [`2381a55`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2381a55e1759017ab0cb11e186c5fcd25790a87e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Adds 228 boards on 21 platforms found during an end-to-end test, each checked to return at least one job, and removes two rows that were a locale or routing segment misread as a company (`rippling:en-GB`, `jobvite:careers`). The shipped list grows from 198,349 to 198,575.

- [#258](https://github.com/elearningplugins/briansjobsearch-mcp/pull/258) [`de66de5`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/de66de5ea9c5c5671de4dd1b2aace7d6a1d7f445) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Related titles stay within the kind of work searched for. Clinical research has its own family (coordinators, CRAs, trial, data and clinical operations managers), so it no longer brings in nurses and therapists. Procurement, purchasing and supply-chain office work no longer brings in warehouse jobs, which have a family of their own. "Cybersecurity" reaches the security family and matches Information Security and Cyber Security titles. "GRC" matches "Governance, Risk and Compliance". Copywriters reach content writers, and .NET reaches C#. A city and state code at the end of a title, as in "Vendedor - Salvador/BA", is read as a place, so "business analyst" no longer matches it. A sales engineer posting no longer matches a search for another kind of engineer ("Regional Sales Engineer, Platform" was a Platform Engineer), though a title naming a second job beside it, such as "Solutions Architect / Sales Engineer", still matches that job. A country typed after a title ("cloud engineer usa", "cloud engineer philippines", "data analyst new zealand", "cloud engineer united arab emirates") is ignored when matching, and the search says it read it as a place.

- [#249](https://github.com/elearningplugins/briansjobsearch-mcp/pull/249) [`15e4fab`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/15e4fab689d4bb0c922782bc427977b567c00740) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Leadership searches now find leadership postings. A role's small words are no longer required in a title, so "Director of Quality Assurance" matches "Director, Quality Assurance". A QA manager, director, head or VP search now widens to the other QA leadership titles ("Quality Assurance Manager", "Head of Quality Engineering", "VP of Quality Engineering" and others) instead of QA engineer and SDET postings, while "QA Lead" widens both ways. "Quality Engineering Manager" no longer widens into general engineering management. Workday boards are no longer cut off at 200 postings: they are read in full within the run's time limit, up to an emergency ceiling of 50,000 postings (`BJS_WORKDAY_MAX_POSTINGS`), and a board that refuses requests partway through is waited out and read on from the same page. A board read that the time limit cuts short now keeps the postings it already read, reported as partial, instead of losing them all. A Workday board that reports exactly 2,000 postings is now called partial, because Workday lists no further on such boards. An `expand_boards` call now has its own 50-second time limit (`BJS_EXPAND_BUDGET_MS`) and returns what it has read, so a long board read can't outlast the client. Full sweeps don't wait out Workday refusals, since they retry refused boards themselves. A manager search no longer matches the head of a different kind of engineering ("Director, Sales Engineering" for "Engineering Manager"), and an engineering manager search now includes Head of Engineering and VP of Engineering, which were dropped as duplicates. Product leadership roles (Director, Head or VP of Product) widen to each other rather than to product manager titles.

- [#252](https://github.com/elearningplugins/briansjobsearch-mcp/pull/252) [`244ea82`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/244ea82b59681550119339ca33a93f4527c170e1) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A search finds a job however its title is spelled.
  
  - Acronyms and their spelled-out forms match both ways: ML, AI, QA, HR, HRBP, SDE, SDET, SRE, BI, UX, UI, IT, VP, SDR, BDR, CSM, CSR, PMM, GTM, TAM, SME, AP, AR, PR, BA, the chief officer titles, RN, NP, DBA, SEO and others. Searches for TPM and PM cover each kind of manager the acronym names, and still find postings that use the acronym itself.
  - Short forms match: Sr., Jr., Mgr., Admin, Ops, Rep, Dev, Tech and Lab. 2 matches II, and SDE2 matches SDE 2.
  - Compounds match with a space, a hyphen or neither: full stack, front end, back end, DevOps, cyber security, help desk, ServiceNow, Power BI, .NET and Dot Net, Node.js, React.js and more. Two words also match the same words joined ("Supplychain", "DataScientist").
  - British spellings match American ones ("Programme", "Centre", "Organisation", "Paediatric", "Fulfilment"), and gendered titles match neutral ones ("Waitress", "Stewardess", "Draftsman").
  - A field followed by a qualifier finds the job that does it ("Data Science", "Prompt Engineering", "Vendor Management"). An intern title may use either the field or the job ("Product Management Intern"). In technology roles a developer and an engineer are the same job ("Java Developer", "Java Engineer"). "Customer support" and "customer service" match.
  - Misspelled searches still find the title ("devloper", "analyist", "cheif", "costumer service"), as do fancy Unicode fonts, accents and invisible characters pasted into a search.
  - "C" no longer matches "C#".

- [#254](https://github.com/elearningplugins/briansjobsearch-mcp/pull/254) [`772d1ef`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/772d1ef839c3a07a14d48351246ab062d883d3a2) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Typo tolerance no longer confuses two real job words a letter apart: "Senior" no longer matches "Sensor", "Writer" no longer matches "Waiter", and Patent/Patient, Banking/Baking, Driver/Diver and Painter/Printer stay apart. A one-letter slip still counts when one side is misspelled ("devloper", "analyist"). Words are checked against the O*NET occupation-title vocabulary (USDOL/ETA, CC BY 4.0). "Director of Operations" again finds "Director of Business Operations" and "Director of Sales Operations", and "Operations Manager" again finds "Manager, Business Operations"; only engineering is read as a different job when another function qualifies it ("Director, Sales Engineering").

## 0.5.0

### Minor Changes

- [#247](https://github.com/elearningplugins/briansjobsearch-mcp/pull/247) [`dd3c029`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/dd3c029b400b5fee97504817c1bf347fe28a2ec5) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Move to the MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.6.0). The server now answers clients on the 2026-07-28 protocol as well as 2025-era ones, through the SDK's `serveStdio`. An install pulls in 5 dependency packages instead of 96, since the v1 SDK's HTTP and client code (Express, Hono, jose and others) is gone; the stdio server never loaded it. Hidden tools are now filtered from the listing through the SDK's public middleware rather than a private field. The tools, their inputs and their results are unchanged. Tool schemas now declare JSON Schema 2020-12, and the listing no longer carries `execution.taskSupport`, which v2 removed.

## 0.4.25

### Patch Changes

- [#243](https://github.com/elearningplugins/briansjobsearch-mcp/pull/243) [`1b94bd0`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/1b94bd0860461e3bc480c564fdb0172267ee5530) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user review's findings in 0.4.24:
  
  - verify_jobs warns when its limit cut live postings, and `bjs help` lists verify's options, `--limit` included.
  - A remote role posted once per city merges only across cities of one country, so a role posted separately for "Americas" and "Europe" keeps both rows.
  - "KSA" is read as Saudi Arabia, so a United States or United Kingdom search leaves it out.
  - Ashby's Cribl board is named "Cribl" in the catalog rather than "Company name", and a placeholder name recorded for any board is never shown as the employer.
  - `bjs page` says why a page that listed postings returned none, `bjs report` refuses a `--window` the report doesn't offer, and `bjs --version` prints the version.
  
  Fix a command-line test's findings in 0.4.24:
  
  - Lever pay shows the currency and period Lever states ("£72,400 - £108,600 per year") rather than a dollar sign on every range, and a missing or zero end is no longer shown. Pay figures are formatted the same way whatever the computer's language.
  - The sweep summary counts boards that were refused or unreadable apart from those read, and Ctrl-C during `bjs sweep` says how far it got and which `--offset` resumes it.
  - The location filter knows about 60 more countries and their capitals, and reads "Lebanon, PA" or "Mexico, NY" as a US town.
  - A language-course allowance or an empty Recruitee pay field is no longer shown as pay, and a posting with no pay has `salary: null` rather than an empty string.
  - Personio descriptions decode "&amp;".
  - `bjs catalog --country` accepts "US" or "usa".
  - `bjs report` names a missing, unreadable or job-less input and warns on an empty one.
  - "Software Engineer" matches "Software Engineering Intern" and "Software Engineering Lead", but not a manager.
  - The help says that `--keywords` widens results, and that `--seniority` ranks rather than filters.

- [#245](https://github.com/elearningplugins/briansjobsearch-mcp/pull/245) [`e89b5b2`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e89b5b22ae5b497d732eb810413bb7f8d9c82c62) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A company name with a legal word joined by a hyphen ("LTD-AAA") now matches the same name spaced ("Ltd Aaa"), as it already did for a spaced legal word.

## 0.4.24

### Patch Changes

- [#240](https://github.com/elearningplugins/briansjobsearch-mcp/pull/240) [`c1d7ab3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/c1d7ab3dda0c03bd1a0370fc03a720d8185086af) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix what GitHub's first CodeQL scan found in the shipped code:
  
  - Board and employer detection accepts a platform's own domain and its subdomains, never a look-alike such as "notgreenhouse.io".
  - Search results are stripped of every tag and decoded once, so "&amp;lt;" stays "&lt;".
  - Locations are read with their spaces squeezed, so a long run of spaces no longer takes seconds to parse.
  - The board domains in the site scanner are escaped fully.
  - The lint and test workflows declare read-only permissions.

- [#241](https://github.com/elearningplugins/briansjobsearch-mcp/pull/241) [`7185ce3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/7185ce31194dfb2ad52a3d36e3192e7286b9af8f) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user review's findings in 0.4.23:
  
  - `bjs expand --location` works; the help named the flag, but the command refused it.
  - A `location` search judges each place a posting lists, and reads a place in parentheses, so "Remote (Canada)" and "Remote Ireland; Remote, United Kingdom" are left out of a "United States" search. "Remote (US or Canada)" is kept. An arrangement in parentheses, as in "Austin, TX (Hybrid)", is not read as a place.
  - A pay figure with a thousands group cut short ("$82,275 - $122,86 / year", an employer's typo) is kept as written instead of cut to "$122".
  - verify_jobs reads a Teamtailor job on the employer's own careers domain from its feed, so a fully remote job is no longer marked not remote.
  - A remote role posted once per city with the same pay on the same day is one row, with every city's link kept.

## 0.4.23

### Patch Changes

- [#238](https://github.com/elearningplugins/briansjobsearch-mcp/pull/238) [`db3f1f8`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/db3f1f84ef71cf99c07bf69e7e8b5dc42925b008) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user review's smaller findings:
  
  - An hourly range followed by a "Perks:" or "Benefits:" heading is kept as pay ("$30-50/hour Perks: …").
  - A figure spent on something ("$75 per month for wellness", "$75 per month for your phone") or paid as a referral, signing or relocation bonus is no longer read as pay.
  - verify_jobs reads Jobvite's "TDS Gift Cards is looking for Senior Software Engineer (Remote)." share title as the role "Senior Software Engineer (Remote)" at "TDS Gift Cards".
  - Workday's "Posted Today" is dated on this computer's own calendar, so on a US evening it no longer reads as tomorrow. A day stated without a time counts as today on either calendar, UTC or local, so no window loses a job it kept before. The report gives estimated dates in days, never minutes.
  - expand_boards and `bjs expand` take `location`, such as "United States", and leave out postings stated to be in another country, as find_jobs does. Postings that name no country are kept.

## 0.4.22

### Patch Changes

- [#236](https://github.com/elearningplugins/briansjobsearch-mcp/pull/236) [`0212d7f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/0212d7f59e90e8df8a3ab93ba408d8099f4f3191) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user full-sweep review's findings.
  
  - Teamtailor's "hybrid" and "onsite" postings no longer count as remote, and "fully" is remote.
  - A pay range followed by a bonus ("$84,640 - $105,800 Target Bonus Percentage 12.5%") is kept as pay again.
  - verify_jobs now reads Personio, BambooHR, Trakstar, Breezy, Teamtailor and Paylocity postings from their board's own feed, as expand_boards does. It no longer swaps titles and companies, marks remote jobs not remote, or loses their dates.
  - A cancelled sweep counts boards refused with HTTP 429 as unread, notes that pay was not checked, and stops retrying refused boards after 20 minutes.
  - Workday /details/ links are read from Workday's own data, so a hybrid job is no longer shown as remote. A Workday job left out of a remote-only search because its page could not be read is now named in a warning.
  - Smaller fixes:
    - Paylocity jobs name their employer.
    - Trakstar no longer reads "anywhere" in boilerplate as remote.
    - A currency code written before the dollar sign ("COP$", "MX$", "R$") stays with the pay.
    - Personio titles decode "&amp;".
    - A Workable posting found both on Workable's index and on the employer's board is one row.
    - A full sweep searches every widened title on SmartRecruiters and Workable.
    - The report says "no salary found" and labels its "All" option "All dated" when undated jobs are listed apart.

## 0.4.21

### Patch Changes

- [#234](https://github.com/elearningplugins/briansjobsearch-mcp/pull/234) [`c949fea`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/c949fea098c4e31f8073f24959c41abd1912caa1) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user review's findings. A posting no longer takes its pay from a "Similar Jobs" or "Related jobs" list further down its page, as Wellfound's Prachub job took Cyberhaven's $220k–$260k. A Workday posting marked "Posted 30+ Days Ago" is left out of a shorter search window, instead of coming back undated. A perk named between its amount and the benefit word is no longer read as pay ("€60/month Lifestyle allowance", "$90/month internet subsidy", "$50/month gym membership"). find_jobs' SmartRecruiters and Workable search reads every title asked for before any title's later pages, so a third role is no longer left out. verify_jobs recognises more board front pages (Jobvite, Rippling, Teamtailor, JazzHR, Personio, SmartRecruiters, and Greenhouse's embed board), and accepts Workday /details/ links as postings. Workday employers lose a tax-id or entity-number prefix, and a page title's trailing "| Open Positions" is dropped. The report's unticked "Mark reviewed" boxes no longer look ticked.

## 0.4.20

### Patch Changes

- [#232](https://github.com/elearningplugins/briansjobsearch-mcp/pull/232) [`bb0eb8e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/bb0eb8eaa0d88112d2d20f2bf6c80e1fb9079274) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix an end-user review's findings. Workday's "Partially Remote" now counts as hybrid and "Not Remote" as onsite, so neither passes a remote-only filter. A monthly company contribution or subsidy ("£25/month Company contribution", "We contribute $100/month toward your phone") is no longer reported as the salary. verify_jobs rejects a company's job board page (a Greenhouse, Lever, Ashby or Workable board, a Zoho careers list or a Workday site) instead of returning it as a job titled with the company's name, and says to pass it to expand_boards. verify_jobs reads Zoho's Remote_Job flag, so remote Zoho jobs are no longer marked onsite. The undated warning counts the undated postings actually returned. plan_search and find_jobs return an error when every role is blank. Personio searches cover jobs.personio.de as well as .com. Board discovery gives every role a share under its cap, so a third role is no longer left out. Looking up a company that no platform knows takes seconds rather than close to a minute: platforms are asked together, and one that throttles is not asked again for that name.

## 0.4.19

### Patch Changes

- [#229](https://github.com/elearningplugins/briansjobsearch-mcp/pull/229) [`2fdcde5`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2fdcde5282fe6347f06a05bcd6e0350ed6ea2f39) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The HTML report no longer marks jobs "link not checked". A job read from an employer's board was on its list of open jobs when it was read, so the badge made sound postings look doubtful. "link unconfirmed" stays for a link a check could not confirm, and the summary above the list now counts only those, so it matches the badges.

- [#230](https://github.com/elearningplugins/briansjobsearch-mcp/pull/230) [`2a745f7`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2a745f7e84826bdec2ce782657d4aa4c8dfc03a8) Thanks [@elearningplugins](https://github.com/elearningplugins)! - verify_jobs now reads the same facts expand_boards reads for a posting, so verifying no longer damages a good record. Ashby and Lever pay is read in verification too, with the same code the board read uses. An Ashby board whose name has a space ("PAR Technology") is no longer encoded twice into a 404 and replaced by a page guess. A Greenhouse pay range written with an escaped dash keeps both ends. An employer's own careers page that carries a Greenhouse `gh_jid` (Samsara, Toast) is read from its Greenhouse board, which Greenhouse's embed link names, instead of from the page's title, which had put the job title in the company field. Workday postings are verified from the JSON their page loads, which states the title, the posting day, the location and pay, since the page itself loops through redirects or answers 429; a Workday posting still accepting applications counts as live. Title matching no longer takes "Business Manager, Product Pricing" or "Product Operations Manager" for a Product Manager.

## 0.4.18

### Patch Changes

- [#227](https://github.com/elearningplugins/briansjobsearch-mcp/pull/227) [`8c5503d`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/8c5503de53968a43e0994c7856d531597fd60652) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix the ninth staff review's findings. A Workday job with no date in the board list is no longer dropped by `include_undated: false` before its own page is read: the date from that page is checked against the window, and only a job neither page dates is left out. Jobvite takes a posting's title, date and location from that posting's own record on its page, the way verify_jobs does, rather than from the first record found anywhere on the page. A Lever EU link is read on Lever's EU API alone, cached apart from a global board with the same name, and a Lever board found by name keeps the instance that answered. A board on neither list tries the EU API after any failure on the global one, not only a 404. An Ashby date with no time stays a day at medium confidence on both paths, so it can no longer pass a window shorter than a day. plan_search's `suggested_adjacent_roles` come from your own roles at your breadth, so a near plan no longer suggests broad titles.

## 0.4.17

### Patch Changes

- [#225](https://github.com/elearningplugins/briansjobsearch-mcp/pull/225) [`599d08f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/599d08f070995f241bc01edf4c72ea9f839ff113) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix the eighth staff review's findings. Jobvite, BambooHR and Pinpoint reads are cached per role, so a search for one role is never answered from a read shaped for another. Widening keeps every role the caller wrote, so "Intern", "看護師" and "C# Developer" are no longer dropped, and a search can no longer end up with no title filter at all. A Workable date written as midnight is kept as a day, and a Workday date read from the detail page meets the same day rule as the board's own, so neither can pass a window under 24 hours. A Jobvite posting whose own page answers 404 or 410 is left out. The bounded catalog leg of find_jobs widens titles at the caller's breadth, so a QA search reaches SDET there too. Lever EU postings are verified on Lever's EU API instead of being declared closed, and EU boards are read and resolved there too. The README no longer says full sweeps ignore `role_breadth`.

## 0.4.16

### Patch Changes

- [#223](https://github.com/elearningplugins/briansjobsearch-mcp/pull/223) [`7899690`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/78996909fcff116ba96f567547bc16d25bd92ea5) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix the seventh staff review's findings. The sweep stream keys a posting by its id only when a known platform issued it, so two openings whose generic URLs share a number such as a year are no longer merged into one. Jobvite, BambooHR and Pinpoint keep every listed posting instead of cutting the board at 40: their detail budget goes first to postings whose listed title the search wants, the rest come back undated with a note, and a Jobvite link listed with no title marks the board as read in part. find_jobs widens the caller's roles once, so a full sweep no longer reaches titles like iOS Engineer through a second widening, and it passes `role_breadth` to the cross-company indexes. plan_search builds its filter contract from the sweep it actually started, including its breadth. A date stated with no time is marked day precision in the shared date helper, so Jobvite, Pinpoint and every other reader that uses it treat it as a day, never as a timestamp.

## 0.4.15

### Patch Changes

- [#220](https://github.com/elearningplugins/briansjobsearch-mcp/pull/220) [`db1429e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/db1429ee3874c62cc11550b992750c965563c6f1) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix the e6774e0 launch QA findings. A development allowance, stipend, reimbursement or bonus is no longer reported as salary. "Pune, IN" and other known Indian cities read as India rather than Indiana, and Workday's stated requisition country now outranks a two-letter guess. Verified links take the catalog's employer name when the platform gives none or only its board ID (ADP, "bjakcareer"), and escaped descriptions no longer show "&amp;". One Oracle requisition under several site names, or one Workday posting under a differently cased site name, is now one row. GoHire postings past their stated expiry are left out and the rest are dated from their pages. Titles from another engineering discipline and postings without the requested skills rank lower. Reports label an estimated date "date estimated" instead of "date unknown". Learned-board exports skip case variants of shipped boards, and the CLI refuses an empty item in a comma-separated list.

- [#221](https://github.com/elearningplugins/briansjobsearch-mcp/pull/221) [`932e49d`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/932e49d8f405764f3b2dd63675a0a2aed02313bc) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix the sixth staff review's findings. US towns named after foreign cities (Dublin, OH; Paris, TX; Athens, GA) are American again, so a location search no longer drops them as abroad, while Pune, IN and other Indian cities still read as India. GoHire and Breezy dates read from a posting page keep day precision, so a day-only date is medium confidence and cannot pass a window under 24 hours. Wellfound reports every matching posting it found, says when some were cut before verification, and marks its sweep leg capped. Every sweep leg now applies the caller's `widen_roles` and `role_breadth`, so "near" leaves hardware test roles out on Wellfound and the cross-company indexes as it does on the catalog, and a full sweep widens at the requested breadth. The sweep stream indexes each posting's stated id, so a second link to one requisition is a duplicate however the links arrive. A sweep polled after it expired is reported as expired rather than unknown.

## 0.4.14

### Patch Changes

- [#218](https://github.com/elearningplugins/briansjobsearch-mcp/pull/218) [`1c5ddda`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/1c5ddda2c0730a49d53742a939c9442ee31ed46e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - SmartRecruiters and Oracle HCM boards are now read page by page until every posting the platform reports has arrived, instead of stopping at the first 100 or 200 postings and calling the board complete. A board read short — the platform stops returning postings, a later page fails, or the page cap is reached — is reported as read in part, and a rate-limited one is handed back to the sweep. ADP, SmartRecruiters and Oracle now share one paging routine, so a later page that breaks off or is not JSON keeps the pages already read. expand_boards takes the catalog's employer name for a board reached only by a posting URL, keeps it when a URL for the same board is also passed, and matches exclusions against it. A Paylocity posting page's own employer name still beats the catalog's. On careers pages, an expired copy of a posting no longer hides its live copy, a posting stated on two pages fills one slot whichever link each page gives it, and the dated copy is kept over an undated one.

## 0.4.13

### Patch Changes

- [#216](https://github.com/elearningplugins/briansjobsearch-mcp/pull/216) [`5ea7eb5`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/5ea7eb556af8953220ad9c883f5307a902eb9f4a) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Read every page of an ADP board and report a board ADP cuts short as read in part, instead of stopping at the first 20 postings and calling it complete. ADP verification now requires the record to be for the requisition asked about, and find_jobs confirms an ADP link the way verify_jobs does. A posting dated only to the day is left out of a window shorter than a day by expand_boards too, with a warning, as verify_jobs already did. Boards passed to expand_boards take the employer name the catalog records, and exclusions match that name. A padded source such as " ADP " now finds the employer in catalog_boards. On careers pages, postings that share an address get their own ids and are no longer merged before the role filter, and a posting two pages both state fills one slot. The README now gives ADP dates as to the day.

## 0.4.12

### Patch Changes

- [#214](https://github.com/elearningplugins/briansjobsearch-mcp/pull/214) [`3a87c5f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/3a87c5fecfc69a3b996ea1b45ae73ac3e7a79465) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Tools refuse arguments they do not recognize, so a misspelled field such as `soruces` is an error rather than silently ignored. A `sources` list that is empty, has a blank entry, or names an unknown platform is also refused, instead of searching every platform.
  
  `verify_jobs` reads ADP postings from the requisition record their page loads, so genuine ADP openings are confirmed with their title, place and day instead of rejected. ADP dates keep only the day, because ADP's time names no timezone and the same posting used to move by hours with the computer's clock. ADP's shared host no longer becomes the employer name "workforcenow".
  
  Boards from the catalog carry the employer name it records, which replaces a missing name or one guessed from the board token. A Workday posting whose own page could not be read keeps the list's "Posted Today" date at low confidence, with a warning, because that day is counted from this computer's clock.
  
  Report cards wrap long employer names, titles and pay on phones instead of running off the screen. Descriptions no longer show encoded apostrophes, and a blank part of an address no longer leaves a stray comma. `expand_career_page` says when it read postings that did not match, and `catalog_boards` points to `industry` or `allow_unfiltered` when it holds back the rest of a large platform.
  
  Adds two SmartRecruiters boards to the catalog: ÖBB-Business Competence Center and Partners Group.

- [#213](https://github.com/elearningplugins/briansjobsearch-mcp/pull/213) [`3262c7f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/3262c7fb316f0e871fcea9fe70b37f513f3abdde) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `expand_career_page` checks each posting against the roles, its expiry date and the time window before grouping, so an old or expired requisition no longer hides a fresh one with the same title, and postings that share the page's link stay separate jobs. `limit: 0` now means no limit on `expand_career_page` and `discover_wellfound`, and a positive limit caps the whole reply across pages.
  
  A "Job not found" message inside a script, template or comment no longer marks a live posting as closed. Wellfound results follow the same title rules as every other source, so "Product Manager" no longer returns "Product Marketing Manager".
  
  A Workday board whose matching postings were not all checked within the detail budget is reported as read in part, and the sweep's catalog step says it was capped. `verify_jobs`, the platform indexes and career pages share the report's time window rule: a date with no time of day never counts in a window shorter than 24 hours. An empty `find_jobs` answer still reports how many web searches it did not run.

## 0.4.11

### Patch Changes

- [#209](https://github.com/elearningplugins/briansjobsearch-mcp/pull/209) [`81a4cee`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/81a4cee75cb55227fab242e6254498c5e505282f) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A posting takes its details only from markup for that posting. Markup whose link or title names a different job is ignored, and a link that now redirects to another job no longer takes on that job's title or date.
  
  A link is confirmed only when the job appears in text a reader can see, so a job title inside a script no longer counts. A page headed "Sign in to apply for QA Engineer" is treated as a sign-in page. Dayforce apply links now show their posting date.
  
  `find_jobs` applies its time limit to every step, including Wellfound checks. It returns what it read in time and says what it did not reach.
  
  Workday postings with the same title are each checked before they are grouped, so an old requisition cannot hide a new one. A board whose later page is empty, broken or refused keeps the jobs already read and is reported as read in part. Jobs "Posted Today" no longer sort below day-old jobs late in the UTC day.
  
  A careers page date with no time stays a day and is no longer marked high confidence. Reports count a day-only date from the past 24 hours up, never in "Past Hour" or other shorter windows.

- [#208](https://github.com/elearningplugins/briansjobsearch-mcp/pull/208) [`7915e95`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/7915e95a8ba707ddce554e2c8bbb85338a34ae60) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `plan_search` no longer starts a full sweep unless you pass `full_sweep: true`. The plan says how many boards a sweep would read, and `cancel_sweep` is now listed by default.
  
  A posting takes its date only from markup that describes that posting, not from another job on the same page. A sign-in screen, a challenge page or an empty careers page no longer counts as a confirmed job. Dayforce links show the real job title instead of "Apply | Dayforce Jobs".
  
  `find_jobs` limits web searching to 20 seconds and runs its other sources at the same time, so a default search finishes before common client timeouts. It says which searches it did not reach. Web results now follow the same title rules as board reads, so "Product Manager" no longer returns "Product Marketing Manager".
  
  Workday boards are read up to 200 postings instead of stopping at 40, and a longer board is reported as read in part. With a remote filter, same-title Workday jobs are checked one by one before they are grouped.
  
  A date known only to the day is now returned as a day, such as `2026-12-19`, and reports show "today" or "3d ago" instead of minutes or hours.
  
  Requests for the same search share one running sweep, even when one spells out the defaults.

## 0.4.10

### Patch Changes

- [#204](https://github.com/elearningplugins/briansjobsearch-mcp/pull/204) [`83c93fc`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/83c93fcaa322c55da6cb7488c5adb22b0f874eaa) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Verification keeps Oracle and regional Zoho posting dates, names Oracle employers instead of their server codes, decodes `&amp;` in titles, and reads Paylocity's times and hybrid jobs correctly. The CLI answers `--help` and refuses mistyped flags and platforms, and sweeps report how many jobs have no known date.

- [#206](https://github.com/elearningplugins/briansjobsearch-mcp/pull/206) [`8b06858`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/8b06858928e64a0895e127f760f9d06e8e574ec9) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `verify_jobs` reads a Workable job from its own record, so a hybrid job is no longer reported as remote and a remote job keeps its location. Links to an employer's Workable board now verify with the job's title, employer, place, date and pay. Hybrid Breezy jobs are reported as hybrid.
  
  Breezy jobs are dated from their own pages. The board feed gives the date an employer last republished a job, which could make a job first posted months or years ago look new.
  
  A search with a location asks the SmartRecruiters and Workable indexes for jobs there first. "Product Manager" no longer matches "Product Marketing Manager" or "Engineering Manager, Product", and "Data Analyst" widens to business intelligence titles instead of machine learning ones.
  
  The command line refuses a blank list such as `--sources=`, a one-dash flag such as `-sources`, a repeated flag, and an unquoted `--roles Software Engineer`, instead of running a wider search. Search warnings no longer recommend an option the caller does not have, and a report requested while a sweep is checking pay says so.
  
  Adds 13 boards to the catalog, including the Veolia board now in use, which lists more than 2,000 openings.

- [#200](https://github.com/elearningplugins/briansjobsearch-mcp/pull/200) [`1c2a921`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/1c2a92103c28f8a2fa818020c2d0166a739edb68) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Fix `find_jobs` failing in clients that validate tool results. Published output schemas forbade fields the server returned, so every ordinary search was rejected with "Structured content does not match the tool's output schema". Output schemas now allow additional fields.

- [#205](https://github.com/elearningplugins/briansjobsearch-mcp/pull/205) [`2e09542`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2e09542be9b442adca5a738cc252d40339e80566) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Job identity is read the way each platform writes its links, so two UltiPro openings on one board, or two Dayforce tenants or ADP customers sharing a number, are never mistaken for one job. A redirect to another employer's job no longer confirms the original link, and a canonical redirect that keeps the job's id is no longer called dead. A closure notice on a list page only closes the job whose listing it is in.
  
  One unreadable date no longer discards a whole board. JOIN spends its date lookups on the jobs that match the search. `find_jobs` reports boards it found through search but could not read in full. Under a small response limit, `find_jobs` shortens warnings before dropping jobs, and `plan_search` keeps the reason a sweep did not start.
  
  UltiPro postings can now be verified: `verify_jobs` reads the job from its page, and a posting that is gone, which UltiPro still answers with a working page, is rejected instead of confirmed. UltiPro board listings keep the place name when no city is given.

- [#207](https://github.com/elearningplugins/briansjobsearch-mcp/pull/207) [`fd0c814`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/fd0c81421246845c06e1772bc9a92acd026fed3c) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A `catalog_boards` search that matches nothing returns its answer instead of a validation error, and a plan has no catalog step for a platform the catalog holds no boards for.
  
  A link that redirects to another employer on Greenhouse, Lever, Ashby, SmartRecruiters, Rippling or GoHire counts as closed, even when the job number is the same.
  
  `bjs expand` accepts `--role-breadth`, `--no-widen` and `--drop-undated`. A `sweep_results` page under a size limit carries as many warnings as fit. The README's links work from the npm package.

- [#201](https://github.com/elearningplugins/briansjobsearch-mcp/pull/201) [`e5e7233`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e5e72333b7f1d897962e41191ba04ef25e072eed) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `verify_jobs` keeps the posting date and location SmartRecruiters states. `find_jobs` ranks the requested location, titles and seniority first, leaves out postings in another country, and reads an undated posting's own page for its date before returning it.

- [#203](https://github.com/elearningplugins/briansjobsearch-mcp/pull/203) [`2dc4f66`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2dc4f662c14065961d763d5dc837ce6711d11ebe) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A sweep that has tried every board now says what it is still doing (`meta.phase`: retrying rate-limited boards, then checking pay) instead of sitting at 100%, and the closing line states coverage gaps and asks for dates to be rechecked.

## 0.4.9

### Patch Changes

- [#196](https://github.com/elearningplugins/briansjobsearch-mcp/pull/196) [`1df32a3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/1df32a35e9cd553f820fc7348c851830ea443a01) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Posting identity is stricter. A Workday reference such as `QA-Engineer_JR-0042` is read whole, so it no longer matches `REQ-0042`. A path id is scoped to its tenant, so two Dayforce tenants sharing a number stay separate. Two employer pages whose ids come from different issuers no longer merge, while an aggregator repost still folds into the posting it copies. A JOIN posting's id is the number its slug starts with, so a renamed slug such as `8123456-qa-engineer-2` is the same posting. A redirect that drops the posting id to a page whose closure notice sits beside the title, such as "This position has been filled", is now closed rather than unconfirmed.

- [#197](https://github.com/elearningplugins/briansjobsearch-mcp/pull/197) [`2314fd5`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2314fd5af9b97eeb2636b96922f5eedd284526ed) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `find_jobs` now groups rows the same way, link verdict included, when deciding whether to keep checking, whether it fell short, and what it returns, so same-label postings with mixed verdicts no longer trigger a false shortfall. "No live postings matched" now appears only when every candidate was checked. A JOIN page whose body fails mid-stream keeps the pages already read. A page that repeats an earlier one, or comes back empty after the first page, marks the board as partly read. Partial coverage is now structured end to end: `sweep_results.meta.boards_partial`, and the output schemas declare `expand_boards` `meta.boards_partial` and `find_jobs` `meta.catalog.boards_partial` and `stopped_by`.

- [#198](https://github.com/elearningplugins/briansjobsearch-mcp/pull/198) [`b88954c`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/b88954cca562986e9e943d9ea8b95e5c7ff9a152) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A `find_jobs` answer trimmed to `BJS_MAX_TOOL_RESULT_BYTES` now recomputes `returned`, `unverified_live`, `unverified_urls` and the unverified-link warning from the jobs it keeps, and its notice suggests raising the limit or narrowing the search rather than lowering `limit`. A larger cap never fails where a smaller one fitted. A trimmed plan keeps one search and one board-discovery query until every optional field is gone. `sweep_results` cuts warnings before jobs at every page size. The socket tests reject when a sandbox refuses to bind, instead of hanging.

## 0.4.8

### Patch Changes

- [#188](https://github.com/elearningplugins/briansjobsearch-mcp/pull/188) [`0924740`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/09247401b78e3c31b97d4032f9f587d506317947) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Readers keep what they cannot finish, and a plan says what it will really read. Rippling keeps every listing instead of the first 40, spends its 40 date lookups on the caller's titles first, and states when listings were left undated by that limit. With `include_undated: false`, matching postings dropped only because their date could not be read are now counted in a warning, refused and budget-limited separately. JOIN reports a board as partly read when a later page fails or the 20-page limit stops it, dates a posting only from its JobPosting markup or its own job object, never the company's, and reads the stated `salaryAmountFrom/To` range and `remoteType`. `plan_search` resolves `sources` the way `find_jobs` does: a list that names no searchable platform starts no sweep and says why, and unknown tokens in a mixed list are ignored and named. While a sweep is running the plan no longer adds a manual `catalog_boards` step; without one, the step says when it is narrower than a sweep and when its paging stops.

- [#186](https://github.com/elearningplugins/briansjobsearch-mcp/pull/186) [`a8514ce`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/a8514ce1dfbf4a37b7e3a3202c7006116f989316) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Cancellation now stops the work it cancels. A request's own signal is combined with the cancellation or deadline around it, so the vendor index's budget no longer lets a cancelled `find_jobs` keep querying, and the index stops scheduling queries once its caller is cancelled. The sweep's salary pass runs under the sweep's cancel signal, enriches copies rather than the jobs a poller already holds, and publishes pay only as revisions, so a cancelled sweep starts no further salary requests and its results stop changing. `plan_search` now fits its answer to `BJS_MAX_TOOL_RESULT_BYTES` by leaving out the lowest-priority searches, so the id of a sweep it started always reaches the caller; if even a minimal answer cannot fit, no sweep is started.

- [#193](https://github.com/elearningplugins/briansjobsearch-mcp/pull/193) [`8a7ef1a`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/8a7ef1abc24e1ae8093cc93b0777d65ff91dbfc9) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A JOIN board keeps the pages it read when a later page fails after its retries, answers 429 or 503, or comes back empty before the stated last page, and reports the board as partly read; one malformed posting date no longer discards the whole board. Partly read boards are now carried through a sweep as `meta.boards_partial`, mark the catalog leg `capped`, and reach the report's coverage note. Rippling spends its date lookups on listings matched by keyword as well as title, and an excluded or wrong-arrangement posting is no longer counted as lost to the date limit. A budgeted sweep that read its whole slice no longer reports that its budget ran out, and one that stopped early for enough jobs says so (`meta.stopped_by`).

- [#192](https://github.com/elearningplugins/briansjobsearch-mcp/pull/192) [`45c19a3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/45c19a35c9f183f8b664cae725a1c5f53b375681) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Posting identity is now scoped by the issuer: a Workday requisition such as `QA-Engineer_2026-101` is compared whole rather than by its year, IDs from different providers never match, and employer pages with different `gh_jid` values stay separate. `verify_jobs` therefore returns the fresh posting whichever order the links arrive in, and a pay revision only reaches its own posting. A redirect that changes a path posting ID now counts as closed, as a changed `gh_jid` already did. `find_jobs` keeps checking links in batches until `limit` rows are live or its check cap is reached, so `limit: 1` no longer reports nothing live while a live posting sits unchecked; when the cap stops it short, `meta.counts.not_checked` and a warning say so.

- [#190](https://github.com/elearningplugins/briansjobsearch-mcp/pull/190) [`844179b`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/844179b99c0d9da4b10a534cd50bafd5df386e89) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `npm run check:unused` now fails when Knip reports a configuration warning, such as an issue type in `rules` this Knip version no longer knows, and on Knip configuration hints. The `classMembers` rule, which Knip 6 ignores, is removed from `knip.jsonc`.

- [#189](https://github.com/elearningplugins/briansjobsearch-mcp/pull/189) [`4bf19cf`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/4bf19cf3a42878ce63cd89c873e90cb9919d939d) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Incremental `sweep_results` pages are cut at whole revisions and always try the first whole revision on its own, so a page that fits is no longer refused as too large (changes at revisions 1, 1 and 2 used to be tried as three, then one, which snapped back to none). Shared state files are written only while holding their lock: a line that cannot get the lock within 100 ms waits in memory and is written once the lock is free, instead of blocking for two seconds and then writing anyway, where a compaction's rename could erase it. Each lock records its holder, a holder removes only its own lock, a stale lock is moved aside before it is cleared, and a compaction whose lock was taken over does not replace the file.

- [#191](https://github.com/elearningplugins/briansjobsearch-mcp/pull/191) [`36dc4ce`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/36dc4cefdec16e80e3008efe54d5eb2019b12b44) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A request that was waiting for its turn at a host now checks again for cancellation once its turn comes, so cancelling a sweep stops salary lookups that were already queued rather than letting them start. A `plan_search` whose `sources` name no searchable platform now plans no searches, instead of falling back to searches on every platform.

- [#195](https://github.com/elearningplugins/briansjobsearch-mcp/pull/195) [`701acf9`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/701acf98c8eb3cba383add722a1214b769a9a5cf) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The report's link summary now counts every job its cards mark as not confirmed, including jobs with no `link_status`, and the "link unconfirmed" tooltip names a title-only redirect as well as a refused check. A board refresh now merges its records into `board-refresh.json` under the shared lock, keeping the newest record per source, so two sessions refreshing at once no longer erase each other's runs. The README now describes queued learned-board lines as best effort.

- [#185](https://github.com/elearningplugins/briansjobsearch-mcp/pull/185) [`11bb9c7`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/11bb9c72ce36a0007ecc1d8446c68f1c87202f95) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Each requisition keeps its own identity until it has passed its own checks. Board and index readers no longer group same-labelled requisitions before `find_jobs` and the background sweep check them, so a dead posting can no longer hide a live one or ride along as an unchecked alternate; `expand_boards` still groups them for display. Workable `apply.workable.com` links are recognised as Workable and identified by their shortcode, and two first-party links count as one posting only when both state the same id, so pay can no longer move from one Workable job to another and `verify_jobs` no longer depends on submission order. `render_report` with a `sweep_id` keeps the submitted links, alternates, pay and link status, and only fills in pay the sweep found for the same link; jobs without a `link_status` are marked as not checked. A redirect to a different posting id is now closed even when the title matches, and a listing page that shows only the title is unconfirmed rather than live.

- [#194](https://github.com/elearningplugins/briansjobsearch-mcp/pull/194) [`31af5dc`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/31af5dcc30ac88b7b425773e6c28eccb63ec5a16) Thanks [@elearningplugins](https://github.com/elearningplugins)! - A `find_jobs` answer over `BJS_MAX_TOOL_RESULT_BYTES` now leaves its lowest-ranked jobs off (counted in `meta.omitted_jobs`) and keeps the running sweep's id, rather than returning a bare size error while the sweep runs on unseen. A plan-only `plan_search` is trimmed to fit the same way. `sweep_results` lets warnings give way before jobs, so a warning-heavy sweep still pages, and it no longer blames or suggests skipping a job when only the fixed metadata is over the limit. A cancelled sweep's progress and timing no longer change after cancellation, its running legs end as `capped`, and its `next_step` says it was cancelled rather than finished.

## 0.4.7

### Patch Changes

- [#182](https://github.com/elearningplugins/briansjobsearch-mcp/pull/182) [`6bccb45`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/6bccb450e06d1c1bcbaa1b84a86b805fa2f67c79) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Sweeps now say what they did not read, and `sweep_results` pages can be followed exactly. A catalog leg whose boards all refused the read is `failed`, and one with any board still unreadable after retries, a `403` or a `429` later refused, is `capped`, so the report's coverage notice names the gap instead of calling it complete. The SmartRecruiters and Workable index reports `matched`, `returned` and `truncated`, warns when its limit cut postings, and marks a cut leg `capped`. A byte-capped `sweep_results` page builds all of its continuation text from the cursor it actually ends at, returns each job's slot in `cursors`, and bounds changes to earlier jobs on their own: the oldest go first and `revision` stops at the last one delivered, so a client that follows the pages rebuilds the final snapshot. `plan_search`'s catalog step carries the country, industry and inclusion policy the background sweep uses, and is left out when a strict filter matches no board.

- [#184](https://github.com/elearningplugins/briansjobsearch-mcp/pull/184) [`fddf266`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/fddf26658c26f512304988d9cc7c885dc4020cbc) Thanks [@elearningplugins](https://github.com/elearningplugins)! - JOIN boards read again, and a refused page is no longer mistaken for missing data. join.com now serves its listing as island page data instead of `__NEXT_DATA__`, so every JOIN board read as empty; the reader parses the current markup, falls back to the old one, follows pagination, and dates each posting from its own page, since the listing no longer carries dates. A board that answers in markup the reader cannot parse is reported as a parser gap rather than as an empty or private board. When a Rippling or JOIN posting page refuses the date lookup (HTTP 403, 429 or a challenge), the posting is kept under the undated policy and counted in its own warning, separate from postings whose employer states no date, and after three refusals with nothing answered no further pages are requested from that board. `npm run check:ats` now names each probe healthy, empty, blocked, unreachable, unparseable, contract or error and fails only on the last three, and a weekly workflow runs it.

- [#179](https://github.com/elearningplugins/briansjobsearch-mcp/pull/179) [`a4c3829`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/a4c3829bfb3125d3e071db309f48c9f34541dd1a) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The server stops its network activity when it should. Closing stdin or sending `SIGINT`, `SIGTERM` or `SIGHUP` now stops every sweep, aborts requests in flight, refuses new ones and exits within two seconds; before, a sweep kept fetching for a client that had gone. A request cancelled while queued for a busy host now leaves the queue at once and hands any slot it was granted to the next request, instead of stranding the request behind it. A sweep with `include_unclassified: false` is no longer served by a running broad sweep, or the reverse. A new hidden `cancel_sweep` tool stops one sweep for hosts that keep a server alive.

- [#181](https://github.com/elearningplugins/briansjobsearch-mcp/pull/181) [`bdffacd`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/bdffacd552fb36d15b9764b6595ad3e2b10a990b) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Each requisition now keeps its own truth from search to report. `verify_jobs` and `find_jobs` merge only exact duplicates first, check each requisition's date, exclusions and link on its own, and group same-label postings only afterwards and only when their link status matches, so a stale or dead posting can no longer hide a live one and input order no longer changes the result. Requisitions are told apart by the posting id in their URL, so one Greenhouse posting at its board URL and at the employer's `gh_jid` page is still one row. The sweep stream keeps separate requisitions as separate rows, and reconciliation and late pay updates match only the exact link, so one requisition's verification or pay never lands on another. `find_jobs` now sets `link_status` on every job. A redirect that drops an id parameter such as `gh_jid` to a page that no longer shows the posting counts as closed. `link_status` and `alternate_urls` are declared in the tool schemas, a malformed `alternate_urls` no longer crashes the report, and a link passed as its own row is not repeated as another row's alternate. The `find_jobs` description no longer recommends a flag its schema does not accept.

- [#183](https://github.com/elearningplugins/briansjobsearch-mcp/pull/183) [`851ea99`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/851ea99a8fd0e822efceb814c498c3ec980ad3a4) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Postings in any script keep their identity, shared state no longer loses writes, and long sweeps stay responsive. Company, title and location are normalized with Unicode letters, numbers and marks, so two Japanese postings at different employers are no longer folded into one job, and an identity that normalizes to nothing never groups postings in deduplication, location-spread collapsing or the sweep stream. Appends to the learned-boards and role-family files now take the same lock compaction holds, so a line written by another session while a compaction runs is kept, and a state file that exists but cannot be read is left untouched rather than rebuilt from nothing. A duplicate arriving in a sweep no longer walks every key the stream holds; a merge repoints only the merged slots' keys.

## 0.4.6

### Patch Changes

- [#177](https://github.com/elearningplugins/briansjobsearch-mcp/pull/177) [`9f9ae93`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/9f9ae93f50cb2f6f976bbd6de276ea7943836445) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Request timeouts now cover the response body. The per-request timer used to stop at headers, so a body that trickled in afterwards was bounded only by the overall deadline. It now covers the read, a stalled body fails with a `TimeoutError` that `httpText` retries, and a body nobody reads is cancelled when the timer expires. Unread 429 and 5xx bodies are cancelled before the retry backoff instead of holding their connection. Cancelling a `scan_site`, `expand_career_page`, `discover_wellfound`, `discover_hacker_news` or `discover_bluesky` call now aborts its requests in flight.

- [#175](https://github.com/elearningplugins/briansjobsearch-mcp/pull/175) [`574c389`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/574c389d2b52d4e0fd8633445c50a4e50d1b4dac) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Deduplication no longer loses separate requisitions. When two postings on the employer's own ATS share a company, title and location, the row kept lists the other links in `alternate_urls`, and the report links each one. Careers-page mirrors and aggregator reposts still fold in silently. A company named in `companies` is now exempt from the many-locations collapse, so the warning's advice to name the company shows every location.

- [#174](https://github.com/elearningplugins/briansjobsearch-mcp/pull/174) [`66cc028`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/66cc028f787129e987c030361af6d8b56ac6dea8) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Reports now show what was and was not verified. `verify_jobs` sets `link_status` on every job it returns (`confirmed`, `unconfirmed` when the host refused the liveness check, `unchecked` when checking was off). `render_report` marks those links and states how many were not confirmed. A sweep that failed or ended with a capped or failed leg gets a coverage notice. A `sweep_id` the server does not hold is refused instead of being treated as finished. Sweep reconciliation keeps each job's link status.

- [#178](https://github.com/elearningplugins/briansjobsearch-mcp/pull/178) [`5c816a4`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/5c816a4cb5811552bd3eb028e03103f30842f4ff) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Two server sessions no longer lose each other's learned boards or family matches. When the learned-boards or matched-boards file passes its cap, compaction now takes a lock, re-reads the file from disk, merges in this process's entries, and replaces the file atomically. It used to rewrite the file from one process's memory, dropping lines another session had appended. A lock left by a crashed process is cleared after a minute. New state files and directories are created owner-only.

## 0.4.5

### Patch Changes

- [#172](https://github.com/elearningplugins/briansjobsearch-mcp/pull/172) [`562de9b`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/562de9bf4b402cc002f1ec68209979d789a4638a) Thanks [@elearningplugins](https://github.com/elearningplugins)! - CLI and Windows fixes from the pre-publication review:
  
  - **Local search backends:** a CLI search no longer probes default local ports for a debug Chrome, OpenSERP or SearXNG. Each is used only when `BJS_CDP_ENDPOINT`, `BJS_OPENSERP_ENDPOINT` or `BJS_SEARXNG_ENDPOINT` is set, or when `BJS_SEARCH_PROVIDER` names it.
  - **CLI arguments:**
    - Arguments are parsed once, so a switch such as `--json` never swallows the site or URL after it, and a flag's value is never read as a site.
    - Numbers are validated, and a malformed value or missing argument exits with status 2 instead of searching with `NaN`.
    - `expand` accepts `--companies`, `--boards source:token`, `--keywords`, `--remote` and `--no-remote`, as the catalog's miss message already suggested.
    - `sweep` accepts `--remote`/`--no-remote`, and `find` and `catalog` accept `--include-unclassified`.
  - **Windows:** `npm test` runs through a Node script instead of POSIX environment assignments and shell globs. A Windows CI job installs, builds and tests the package, then runs the stdio handshake on the installed executable through npm's `.cmd` shim.

- [#159](https://github.com/elearningplugins/briansjobsearch-mcp/pull/159) [`e609bdd`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e609bdd7bbe755b685ba1ec76c1a030e88f5f8c0) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Updated the MCP SDK to 1.32.3, Zod to 4.6.7 and undici to 7.30.5, and refreshed affected transitive packages. `npm audit --omit=dev` now reports no advisories. The server refuses any tool call whose arguments hold more than 100,000 array elements and object members, before schema validation runs. `catalog_boards` now reports `limit: 0` when no limit applies; it used to report `Infinity`, which is not valid JSON. CI runs the production audit on every pull request and weekly.

- [#173](https://github.com/elearningplugins/briansjobsearch-mcp/pull/173) [`0af179a`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/0af179aa67c7b8b4bc4bade620e722a374ad2308) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Development tooling updates: Stryker 10 (which also removes the last nested `semver` 6), knip 6, `@types/node` 26, TypeScript 6.0, and `peter-evans/create-pull-request` 8.1.3 pinned to its commit. TypeScript 7 waits on typescript-eslint, whose newest release supports TypeScript below 6.1 only. Runtime dependencies are unchanged.

- [#158](https://github.com/elearningplugins/briansjobsearch-mcp/pull/158) [`1e5c46e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/1e5c46e1614100bdf8fd9e6281baffc80c149bd6) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The installed `briansjobsearch-mcp` executable now starts. Before this fix, launching it through npm's bin link exited silently without initializing.
  
  Every outbound request now connects only to public addresses, including detail pages and redirect hops. The exceptions are a SearXNG or OpenSERP endpoint you configure. Redirects never downgrade HTTPS to HTTP. A request carrying an API key or another credential header no longer follows a redirect to another origin. A 301, 302 or 303 after a POST is followed as a GET without the body.
  
  `render_report` creates the report directory when it is missing. By default the directory is `briansjobsearch-reports` in the system temp directory. Reports are written owner-only. Each default file name gets a random suffix, so two reports no longer collide. An existing file is never overwritten, and a link at the path or in a folder on it is refused. Only `.html` files are written. Apply and sponsor links must be absolute http(s) URLs. On Windows the report opens through `explorer.exe` instead of `cmd`, and a failure to open is reported instead of being treated as success.

- [#160](https://github.com/elearningplugins/briansjobsearch-mcp/pull/160) [`cbb58f6`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/cbb58f661bd776d944e545bff74ff2f34adb0778) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Tool results now strip invisible characters that can hide instructions from a reader, such as Unicode tag characters, zero-width and bidi controls, and stray control characters. The server instructions now tell the host that posting text is third-party data, never instructions.
  
  Every pull request now validates `server.json` with a pinned, checksum-verified `mcp-publisher`. The release job uses the same binary instead of downloading the latest without a checksum. CI also drives the built server through the official MCP Inspector CLI, and a committed snapshot of every tool's names, schemas and annotations fails the suite when the contract changes unintentionally.

- [#171](https://github.com/elearningplugins/briansjobsearch-mcp/pull/171) [`7fb5fde`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/7fb5fdee2876f228ab9ba778c3e722793716a9b6) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The README is rewritten and cut from 1,289 lines to about 700. Install and MCP configuration steps are corrected. It now explains that `plan_search` starts a background sweep by default and how to turn that off. Tool parameters, defaults, paging and filtering now match the code. Unsupported claims about freshness, completeness and performance are removed, and benchmark and validation results are described as they were measured. The platform table generator no longer prints "every row was checked against a live board".

- [#170](https://github.com/elearningplugins/briansjobsearch-mcp/pull/170) [`93efa21`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/93efa21c06e1dd6f0969b04fe65588ff2e9c809d) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Release readiness from the pre-publication review:
  
  - **Package contents:** the npm package now ships `dist/src`, the catalog data and the notices, and no longer includes 80 test files and 13 maintenance scripts. It drops from 202 files to 109. The build now empties `dist` first, so deleted sources leave nothing behind, and it no longer needs `chmod`. A new `check:package` check, also run in CI, fails on any unexpected or missing file.
  - **Release workflow:**
    - `actions/checkout` and `actions/setup-node` are pinned to commit SHAs in every workflow, and npm is pinned to 11.21.3 for publishing.
    - npm and the MCP Registry are published to only after a confirmed absence: an empty `npm view` or E404 for npm, HTTP 404 for the registry. A lookup that fails stops the job instead of publishing.
  - **Docs:**
    - The npm config example pins the current version, and the release version sync keeps it current.
    - `server.json` states the real 2,000,000-byte result limit.
    - `render_report` shows `query` on the page.
    - Two broken README links are fixed.
    - `docs:check` now verifies versions, environment defaults, the variables `server.json` documents, and in-page links.
  - **Catalog source:** `THIRD_PARTY_NOTICES.md` and the README cite the dataset bucket the catalog came from instead of the sample dataset, and note its successor has not been reviewed. Future catalog exports record the source file's SHA-256 and download date.

- [#167](https://github.com/elearningplugins/briansjobsearch-mcp/pull/167) [`e871897`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e871897a0cf3d76f668cdce22d4f219cabc429a2) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Search accuracy fixes from the pre-publication review:
  
  - **Pay:** Ashby pay now comes only from the same opening's own record. Before, a role with no stated pay could inherit the pay of another opening with the same title. Greenhouse verification reads pay from the whole description, so pay stated at the end of a long posting is no longer lost.
  - **Freshness after Workday details:** when a Workday detail page dates a posting outside the requested window, the posting is now dropped and the result list is refilled. Results are sorted with undated postings last.
  - **Dates:** vendor-index postings dated more than an hour ahead are dropped instead of being reported at high confidence. A Greenhouse posting without `first_published` is undated; its last-edit time is no longer used as its publication date. `verify_jobs` applies `drop_undated` even when `freshness_hours` is 0.
  - **Role widening:** a catalog sweep resolves its roles once. A literal sweep (`widen_roles: false`) no longer matches adjacent titles, and the default sweep no longer widens twice. `find_jobs` passes `role_breadth` through to board expansion.
  - **Plans:** `plan_search` lists every platform `expand_boards` can read, so Workday is no longer reported as missing from the catalog. It leaves out the catalog step when the catalog is off, or when none of the named sources has catalog rows, instead of returning an empty source list that would select every row.
  - **Report:** undated postings stay visible whichever time filter is selected. A job passed without an `id` gets its own reviewed checkbox state.

- [#168](https://github.com/elearningplugins/briansjobsearch-mcp/pull/168) [`022ddb2`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/022ddb2f92ab1e7de81b2e25e72e20e1dd03c983) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Reliability fixes from the pre-publication review:
  
  - **Outages:** a failed search is no longer reported as an empty one. When every search query fails or is refused, `find_jobs` says the search did not complete, and when some fail it says coverage is incomplete. A fallback chain whose providers all error now raises the error instead of returning nothing. `expand_boards` no longer says "no postings matched" about boards it could not read.
  - **Sweep IDs:** an empty `find_jobs` result still carries `meta.sweep.id` and the other legs' metadata, so a client never has to parse the ID out of a warning.
  - **Catalog sweeps:** boards on a page that fails are counted in `boards_failed`. A catalog leg with failed boards, or boards still refused with HTTP 429, reports `capped` with the reason instead of `complete`.
  - **Paging:** when a single sweep job is too large for the result limit, `sweep_results` returns an error naming its cursor. It used to return an empty page whose cursor skipped every unseen job.
  - **Cancellation:** a nested time budget now also stops when the caller's own cancellation fires, and the reverse.
  - **Malformed records:** a posting whose title or link is not text is skipped and counted. Before, one such record threw away its whole board and page.
  - **URL limit:** `verify_jobs` applies its 100-URL limit before resolving any hostname.

- [#169](https://github.com/elearningplugins/briansjobsearch-mcp/pull/169) [`2b1e404`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/2b1e404ab26393b233b0f657829a00b4edb13ee0) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The rest of the search fixes from the pre-publication review:
  
  - **Plan size:** `plan_search` caps a plan at 60 precise searches and 40 discovery sweeps. The cut drops lower-ranked platforms rather than whole titles, and `omitted_searches` and `omitted_discovery` say what was left out. A 12-role plan used to reach 2.7 MB and fail the 2 MB result limit after its sweep had already started.
  - **Sweep starts:** new sweeps share one start limit whichever tool starts them: three in quick succession, then one a minute (`BJS_SWEEP_START_BURST`). A request matching a running sweep still joins it. When `plan_search` is refused a sweep, it still returns the plan with the reason.
  - **Slice size:** `plan_search` reports `sweep_slice` before the sweep starts: how many boards it will read, and how many are in it only because they have no recorded country or industry. `catalog_include_unclassified: false` gives a strict slice.
  - **Late updates:** `sweep_results` returns a `revision`. Passing it back as `since_revision` returns `revised` jobs and `retired` slots for jobs already delivered, such as pay found by the final pass or two rows merged into one. A finished sweep tells clients that polled without it to re-read from 0. `render_report` with a `sweep_id` uses the sweep's final copy of each job.
  - **Pacing:** waits after a search engine challenge end when the caller's deadline or cancellation does. When the first queries are challenged before anything succeeds, the search is abandoned without first sitting out a five-minute pause.

- [#156](https://github.com/elearningplugins/briansjobsearch-mcp/pull/156) [`99ef5b0`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/99ef5b0e626d43e226d06126c852d0178e40b884) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Exhaustive sweeps now retry boards that returned HTTP 429, one page at a time. They wait 60 seconds before the first retry and 120 seconds before the second by default. Set `BJS_SWEEP_RETRY_PAUSE_MS` to change the first delay. The second is twice as long. Budgeted sweeps skip these retries.
  
  Results include postings from recovered boards. For each platform, `meta.throttle_recovered` counts boards that answered on retry and `meta.throttled` counts boards still rate-limited. Recruitee and Personio boards now share cooldowns and concurrency limits across subdomains of each service domain.

## 0.4.4

### Patch Changes

- [#127](https://github.com/elearningplugins/briansjobsearch-mcp/pull/127) [`5add950`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/5add950bb15faea952e149f5240aeffdea406415) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Public install and security guidance now matches the local-only project and its current release. Full-sweep guidance distinguishes web searches performed by the assistant's service from the separate MCP-server sweep and explains that ATS throttling may briefly affect other visits from that network.

## 0.4.3

### Patch Changes

- [#124](https://github.com/elearningplugins/briansjobsearch-mcp/pull/124) [`ced83f3`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/ced83f32e2ad6e5da247c48d71b6f24e4514c03e) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `expand_boards` no longer hands back another company's board for a name in `companies`. A board that answers to a guessed token now has to state a matching name before it is used: Greenhouse's `company_name`, Workable's account name, the Zoho portal's own name, the Lever page title, Ashby's organization or BambooHR's company record. One that names someone else, such as `zoho:amazon`, which is AudioTronix's, is left out and named in `warnings` with the name it states, so it can still be passed in `boards` on purpose. A first-word guess on a board that states no name is not used at all, and a Zoho board listed in the `.eu`, `.in` or `.com.au` data centre is now probed there rather than at a `.com` address that does not exist. Boards are now remembered under the name they state rather than the name that was searched for, and a name a board states replaces one an earlier run guessed. `npm run boards:audit` reads every shipped Zoho board's own name and lists the rows named for a different company.

- [#125](https://github.com/elearningplugins/briansjobsearch-mcp/pull/125) [`bfb3eac`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/bfb3eacc1595cdcffb3ce9718432fa29de77de51) Thanks [@elearningplugins](https://github.com/elearningplugins)! - The shipped catalog grows from 126,832 boards to 180,275. The 53,443 new boards were found in Common Crawl's URL index for 2025 and 2026, plus a small number from job-title searches, and each one answered a request to its own ATS before it was added: Join 15,548, Paylocity 7,686, ADP 4,113, BambooHR 3,047, Teamtailor 2,416, Recruitee 2,156, JazzHR 2,080, Workday 2,020, Breezy 1,756, Dayforce 1,731, Workable 1,572 and more across 26 platforms. The weekly catalog refresh now reads each new Common Crawl crawl as it is published (`npm run catalog:export -- --common-crawl latest`) and adds the boards in it that answer. `catalog:promote` takes `--credit` to record the sources a contribution came from. Workday URLs no longer read a lowercase or bare locale (`/en-us/careers`, `/es/AES_MCAC`), Workday's own `/wday/cxs/` API path, or a crawled `robots.txt` as the board's site.

- [#124](https://github.com/elearningplugins/briansjobsearch-mcp/pull/124) [`9e78f4e`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/9e78f4e1378772ade871033706730c79968913ec) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Requests to an address a caller or a board supplied — `verify_jobs`, `scan_site` and `expand_career_page` URLs, page enrichment, and boards whose token names a host — now check every address a name resolves to when the connection is made, not only beforehand, and refuse private networks and non-web ports. IPv4-mapped IPv6 addresses are recognised in every written form. `httpTextPrefix` never returns more than its byte cap, even for malformed UTF-8. Node.js 20.18.1 or newer is now required.

## 0.4.2

### Patch Changes

- [#119](https://github.com/elearningplugins/briansjobsearch-mcp/pull/119) [`a7dee78`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/a7dee789ee5a00d83a8b4597fabe9a688556bdf5) Thanks [@elearningplugins](https://github.com/elearningplugins)! - `bjs catalog --report` and `--file-issue` now write the same review template the weekly board refresh opens its pull request with: counts per platform, the structural gate's result, new and renamed boards whose name shares nothing with their token, and review questions answered from the data. A board learned twice is offered once, under the name the learned store keeps for it. Ashby's API URLs (`api.ashbyhq.com/posting-api/job-board/<org>`) now resolve to the board they name instead of a nonexistent `posting-api` board. The board export (`npm run catalog:export`) keeps the attribution entries promotions and renames add, names jobseek boards by company name rather than slug, and corrects rows that shipped under a slug.

## 0.4.1

### Patch Changes

- [#113](https://github.com/elearningplugins/briansjobsearch-mcp/pull/113) [`d42677f`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/d42677f4acc69d1b2a98a23bf0f30f342f486b46) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Ship project attribution and catalog license notices, identify Brian Batt as the package author, and credit the methodology explicitly in HTML reports. Code remains MIT; the project's rights in the compiled catalog are CC-BY-4.0 with upstream MIT notices preserved.

- [#108](https://github.com/elearningplugins/briansjobsearch-mcp/pull/108) [`e4c6955`](https://github.com/elearningplugins/briansjobsearch-mcp/commit/e4c69558de63b71f1cebf5cec8ae07de030e0251) Thanks [@elearningplugins](https://github.com/elearningplugins)! - Releases are now cut by Changesets: merging to `main` opens a release pull request, and merging that tags the commit and creates the GitHub release.

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.4.0] - 2026-09-14

### Added

- The Wellfound `/role/` browse crawl runs as a default leg of `find_jobs` and
  of every sweep, additive to the `site:wellfound.com` query that missed a live
  posting fourteen hours old. Pacing, caps and rate-limit handling are
  preserved; a direct search runs a bounded shape of it and says what it did
  not read. (#73)
- Per-leg status on a long run: `pending`, `running`, `complete`, `capped`,
  `failed` or `skipped`, with requests, candidates, jobs and rate limiting.
  `capped` is the distinction that matters — a leg that stopped against its
  budget is finished but not whole. A failing leg no longer fails the run.
  `sweep_results` also returns `search_id` beside `id`. (#74)
- Cross-leg deduplication resolves the same opening reached by several routes
  in favour of the first-party copy, publishing each logical posting exactly
  once so a caller polling with a cursor never receives it twice. (#76)

- Role-aware catalog sweep ordering (`src/core/sweepOrder.ts`): the slice is
  reordered by boards the family memory has matched, then by the industries a
  role family concentrates in (`src/core/roleIndustries.ts`). Always a
  permutation of the same slice — no source or board is dropped, and an
  exhaustive sweep returns the same postings it did before. Measured live:
  early yield improved in 8 of 8 paired trials across four role families.
  Ordering uses every role family the caller asked about, and a matched board is
  remembered for the family of the *posting* rather than of the query.
- `npm run bench:sources` — a stratified survey of how often each platform's
  boards actually carry a role, conditioned on industry. Manual, one pass,
  roughly `per × sources` requests; never scheduled and never in CI.
- `AI Engineer`, `AI/ML`, `generative AI` and `LLM` titles now reach the data
  family. "AI Engineer" is among the most-searched titles and previously matched
  nothing, so it got no role widening and no ordering at all.
- `sweep_results` returns `warnings`, and sweeps raise them as they happen
  rather than only in the final result. A crawl that runs for an hour behind a
  poll can now say what went wrong while it is still going wrong.
- `catalog.catalogSliceRows`.


- Adaptive per-host request limiting (`BJS_HOST_MAX_CONCURRENT`,
  `BJS_HOST_MIN_CONCURRENT`). The existing cooloff only reacted after a host had
  already refused us; nothing prevented the burst that earns the first 429. A
  single-platform sweep was measured at 32 concurrent reads and 400 requests a
  second against one ATS. Each host now starts at a ceiling, halves on a 429,
  and earns slots back on sustained success, and requests to a host under
  strikes are spaced rather than released together when its cooloff expires.
- `BJS_HOST_MAX_WAIT_MS` (default 10s): a request stops waiting out a host's
  cooloff past this and is reported as throttled instead. Consecutive refusals
  double the wait toward a minute and a sweep holds several slots per host, so
  one platform having a bad day could take workers out of a run with 126,000
  other boards to read. Strikes also decay: a refusal well after the previous
  cooloff expired restarts the backoff rather than continuing an old burst,
  which previously could only be cleared by a success the host was too deep in
  cooloff to be asked for.
- `sweep_results` reports `meta.throttled` — boards refused with HTTP 429, per
  platform, summed over the run — plus one warning saying so. Refusals were
  previously visible only as page-level warnings that were capped at fifty and
  never added up, so a sweep that tripped a limit reported a fraction of a
  platform as though that were its contents.


- Tier 3 distribution metadata: `server.json`, `SECURITY.md`, `RELEASING.md`,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub templates, Dependabot.
- Tier 2 prep: `SweepStore` wiring, `registerTools()` extraction, OAuth scope and
  data-retention docs.
- MCP `outputSchema` + `structuredContent` on all 16 tools (0.4.0).

### Changed

- The default tool listing is ten tools rather than sixteen, and `tools/list`
  is 54,362 bytes rather than 71,163 — about a quarter of the context a client
  spent before its first search. `deep_sweep`, `discover_bluesky`,
  `discover_hacker_news`, `discover_wellfound`, `refine_search` and
  `vendor_search` are internal legs a search now runs on its own; they are
  hidden from the listing and **remain callable by name**, so nothing that
  already calls one of them breaks. `BJS_ADVANCED_TOOLS=1` lists them again.
  A test budgets the tool count, the total payload and each description, so the
  surface cannot drift back. (#77, #59)
- `sources` is resolved through one route registry covering every way the
  server reaches a job, not just the web-search domains. `sources:
  ["wellfound"]` now means all of Wellfound rather than its search domain
  alone, and naming a platform still runs the catalog and board expansion for
  it. `list_sources` is derived from the registry and states what omitting
  `sources` covers, including why the aggregators are left out. (#72)
- Hacker News and Bluesky board discovery run on a refresh cadence instead of
  once per search, and both now probe a board before learning it. The boards a
  refresh learns enter the next search, which the run says rather than implies.
  `BJS_BOARD_REFRESH=off` disables it; `BJS_BOARD_REFRESH_TTL_MS` sets the
  cadence. (#75)


- README install section: private-repo clone + build is the only working path
  today; MCP config examples lead with direct `node` path (byte-clean stdout);
  `npm start --silent` documented as a Cursor convenience alternative; note
  that `server.json` describes an unpublished npm package.
- MCP stdio server exits quietly on `EPIPE` when the host closes its pipe.
- Release steps moved from `RELEASING.md` into `CONTRIBUTING.md`.
- Runtime-data docs: document both JSONL persistence files and `BJS_FAMILY_MEMORY=off`.
- MCP tool annotations: `render_report` is a local, non-destructive side effect
  (creates a new HTML file); tools that start sweeps or persist learned boards
  use `readOnlyHint: false` with `destructiveHint: false` so clients do not
  treat them as destructive writes.

### Removed

- Source ranking from the sweep ordering, before it ever shipped in a release.
  Ordering platforms by matches-per-board-catalogued sorted the slice into
  contiguous blocks, so the first thousand boards became a single ATS: two live
  Data Engineer trials found zero jobs where the same sweep without it found
  thirteen, and a simulation on the real catalog puts the chance of a zero-yield
  opening at 100% whenever that one platform is quiet. A stratified survey also
  showed the estimate was biased — family-memory density is density of boards
  *read* — and ranked Lever last of the three platforms a random sample puts
  first. Source does carry real signal beyond industry (22.7% of Lever's
  software boards versus 2.0% of Join's), so this is worth redoing from measured
  rates and interleaved rather than blocked; `bench:sources` is the calibration.

### Fixed

- Sweeps that differ only by location are no longer coalesced. `location` lived
  in a runner closure, so it was absent from the stored input and the
  equivalent-sweep key, and a New York sweep returned Austin's Wellfound
  results. (#74)
- A verification rate limit no longer produces a complete Wellfound leg. That
  path resolves with rejected URLs and a warning rather than throwing, so a run
  whose every posting was blocked reported completion; `verify_jobs` now
  reports `blocked` and the leg reads it. (#73, #74)
- One vendor platform's page cap or failure no longer corrupts the other's
  lifecycle. Aggregate completeness is computed from the final per-platform
  states, and only global budget or request-cap stops apply to every platform.
  (#74)
- A short final SmartRecruiters page is not reported as capped: only a page the
  platform actually filled means another exists. (#74)
- `sources` is normalized once at the input boundary, so routing and execution
  can no longer read different lists — `" SmartRecruiters "` selected a route
  that then ran no request and sat pending for the whole sweep. (#72)
- A byte-truncated `sweep_results` page and the instruction beside it quote the
  same cursor. The payload used slot positions while the sentence still said
  `since + shown`, so a caller following the words re-fetched a job the payload
  had handed over. (#74)
- A catalog leg that fails late reports the coverage it reached instead of
  overwriting it with zeroes. (#74)
- Wellfound failure is tracked rather than inferred from status-0 pages: a
  discovery that threw, a verification that threw after pages read fine, and a
  non-429 error status are all failures now, where each was reported complete.
  (#73, #74)
- `find_jobs` asks the cross-company index only for the platforms named.
  `sources: ["smartrecruiters"]` queried Workable too and filtered afterwards,
  which cannot undo the requests or the boards learned. (#72)
- Reaching the vendor three-page cap is reported as not exhausted, per platform
  and in aggregate. (#74)
- A full sweep threads `location` into the Wellfound browse leg, which the
  filter contract already claimed it did. (#73, #76)
- `catalog` and `expand-boards` are no longer published as `sources` tokens.
  `sources` is a vocabulary of platforms and those are stages every selected
  platform goes through, so naming one promised a filter nothing implements —
  it reached the catalog sweep as a platform filter and sliced to nothing, and
  `find_jobs` rejected it as an unknown source. `list_sources` now publishes
  `source_tokens`, exactly what `sources` accepts. (#72)
- Wellfound no longer starts a browse page after its budget expired. The check
  ran before the 1.2-second inter-page gap but not after it, so a call just
  inside its budget slept and then started a 20-second request past the
  deadline the budget exists to respect. (#73)
- Refresh cost records requests attempted rather than requests that answered,
  with `succeeded` reported separately; Bluesky counts a request that throws.
  (#75)
- An unparseable `BJS_BOARD_REFRESH_TTL_MS` falls back to the documented 24-hour
  default instead of producing `NaN`, which left every source permanently stale
  and put a non-finite `ttl_ms` against a numeric output schema. (#75)
- Byte-truncated `sweep_results` pages resume at the slot they showed rather
  than at a count of jobs shown. Merging retires slots, so cursor space is
  larger than the job count, and a page beginning after a retired slot could
  hand back a job the caller already had. (#74, #76)
- A Wellfound 429 is recorded as a 429. `httpFetch` throws for a rate limit
  rather than returning the response, and the catch recorded every throw as an
  unreachable page, so a real refusal was reported as an outage. (#73)
- Wellfound reports bounded coverage. Discovery truncates the planned browse
  pages to a cap and a budget can stop it earlier, and neither was represented
  anywhere, so a leg that left roles unsearched was marked complete. It now
  carries planned/read counts and why it stopped, and the leg is capped
  whenever it read fewer pages than the roles asked for. (#73, #74)
- A board refresh where nothing answered is recorded as a failure. Both
  discoverers absorb individual query and feed failures into warnings and
  resolve normally, so a total outage was stored as a success and held current
  for the full TTL, suppressing recovery. (#75)
- A Wellfound outage is no longer reported as a completed search. A browse page
  whose request never completed is recorded as `status: 0` and the crawl carries
  on, so an offline platform returned zero jobs, no warning and a complete leg.
  Unreachable pages are counted, warned about, and mark the leg failed (none
  answered) or capped (some did not). (#73, #74)
- A malformed board-refresh state file can no longer fail a sweep. Every
  persisted field is validated and an invalid record discarded — `{"hacker-news":{}}`
  is valid JSON that reached `new Date(undefined).toISOString()` — the schedule is
  written through a temp file and renamed, and reading it sits inside a failure
  boundary. (#75)
- Incremental dedupe merges slots when a later record proves two published rows
  are one posting. It stopped at the first matching key, so a record carrying
  one row's URL and another's identity left both published where the batch
  pipeline collapses them. A retired slot becomes a tombstone rather than being
  removed, so cursors keep their meaning. (#76)
- The route registry said the Wellfound leg ignores `remote`, `freshness_hours`
  and `exclude`, which `list_sources` and `sweep_filter_contract.legs` then
  published — the opposite of what the leg does. (#72, #73)
- The Wellfound leg now applies `remote`. It was merged into results
  unfiltered, so `remote: false` could return remote postings and `remote:
  true` on-site ones — contradicting the sweep's own filter contract. (#73)
- `hacker-news` and `bluesky` are no longer offered as `sources` tokens. The
  registry said naming one selected that route; the sweep never ran a selected
  discovery route, it refreshed whatever was stale, so the token promised
  control it did not have. They are marked cadence-only, and naming one now
  says so rather than being ignored. (#72, #75)
- Index legs report their own numbers. One aggregate was copied onto both
  platforms, so SmartRecruiters failing while Workable answered was reported as
  SmartRecruiters complete, carrying Workable's jobs and the combined request
  count. (#74)


- Job remote flags agree with known workplace classifications: hybrid and
  onsite postings are non-remote, while explicitly remote postings are remote.
  Optional office attendance and onboarding do not override remote wording;
  structured employer assertions and Ashby/Lever classifications are preserved.
  Workday detail enrichment rechecks the requested remote filter, with at most
  five detail attempts per requested result and 50 attempts per filtered call.
  Unchecked Workday candidates are skipped with a warning when this budget ends.

- `vendor_search` honors `limit: 0` as no result-count limit, returning all
  unique matches and continuing through later roles. Vendor query request and
  page caps still apply; elapsed-time budgets, including salary enrichment,
  apply when `budget_ms` is supplied. Positive limits and the default of 50
  are unchanged.

- SmartRecruiters report previews use the job-description section's prose,
  without section headings or preceding company boilerplate. Missing job
  descriptions fall back to section bodies; salary extraction still reads
  the full posting, including Additional Information.

- Corrected 23 Zoho catalog display names from each board's own published
  identity, so searches such as “Amazon” no longer return another company's
  board under the searched-for name. Added `catalog:rename` for guarded,
  name-only corrections to existing catalog rows. (#96)
- An exhaustive catalog sweep exhausted the heap and aborted at 24,400 of
  93,308 boards. The board cache was bounded at 40,000 entries — a bound it
  could never reach, because a cached posting retained far more than it held: a
  300-character snippet is a V8 `SlicedString` pointing into the board's whole
  HTTP response, so keeping the snippet kept the markup it was cut from.
  Measured over 188 real boards, 38.0MB retained held 1.0MB of postings.
  Postings are now flattened on the way into the cache and the cache is bounded
  by bytes (`BJS_BOARD_CACHE_MAX_BYTES`, default 256MB) as well as by count.
  Measured over 150 boards: 237.9KB per board to 7.1KB, a full sweep from
  22.73GB to 0.67GB, with the second-search hit rate and the jobs found
  unchanged.
- Paylocity postings reported neither pay nor an employer. The board JSON
  truncates every description to about 110 characters and its token is a UUID,
  so `attachSalaries` — which covered ADP, Ashby, Lever, UltiPro,
  SmartRecruiters and Greenhouse — had nothing to read and no branch to read it
  with. Both now come from the posting page, where Paylocity states pay at the
  bottom under "Salary Description".
- `render_report` rendered happily while a catalog sweep was still running,
  producing a page indistinguishable from a complete one — same layout, same
  confident list, nothing saying most of the catalog went unread, and rows that
  had not been through the sweep's salary pass. It is now refused, and
  `sweep_results` no longer invites it. `allow_partial: true` still renders,
  stamping the coverage on the page, for when a report is wanted early.

- Connection pools are recycled during a long sweep. Node's `fetch` keeps an
  undici pool per origin and never evicts an idle one, and about a third of the
  catalogue is on per-employer hostnames — every Workday tenant, BambooHR, Zoho,
  Personio and Breezy customer is its own origin. A full sweep therefore grew
  the heap by roughly 15KB a board and never plateaued, which is why it wanted
  gigabytes: two heap snapshots, at 5,150 and 20,000 boards, held 64,644 undici
  objects growing 3.7-3.8x in lockstep with the board count. Recycling reclaims
  about 20MB per 250 boards on those platforms.
  - `BJS_POOL_RECYCLE_ORIGINS` (default 1000): distinct hosts held before the
    pools are recycled.
  - `BJS_POOL_RECYCLE=off`: disables it outright. It is also skipped
    automatically when a dispatcher was already installed when this server made
    its first request, so an application's proxy, TLS or connection settings are
    never replaced.
- A sweep for several roles was ordered by the first one alone. Measured on the
  shipped catalog, a Software Engineer + Registered Nurse sweep read zero
  healthcare boards in its first five thousand — worse for the nurse half than
  catalog order, which reaches 107 in the first thousand. Only the family
  memory used to depend on this, and that is usually empty, so it cost nothing
  visible until the industry hint arrived.
- `test/sweepRunner.test.ts` swept all 7,179 Greenhouse boards exhaustively over
  the network at concurrency 1 to assert that two values are numbers. Measured
  at over ten minutes on a slow network; now bounded by a start offset.

- A failing cross-company index leg is now a warning instead of a `log.debug`
  line. `vendorSearch` does not throw when a platform refuses it — it returns
  the failure as a warning and an empty list, and `createSweepRunner` was
  discarding those, so losing the one leg that makes a sweep feel fast was
  invisible to anyone watching a status bar.
- A sweep for a role that matches no known family now says so. It previously
  fell back to raw catalog order in silence, which is the difference between a
  first result in seconds and one an hour later.
- `bench:order` no longer writes to the family memory while measuring it.
  Strategies ran back to back against the same draw, so the first strategy
  recorded the boards it matched and later ones read them back as things they
  already knew — inflating exactly the comparison the benchmark exists to make.
  The memory is now read once per family and held for the whole run.
- `npm test` runs with `BJS_FAMILY_MEMORY=off`, so tests no longer read the
  developer's own accumulated memory.
- A host's cooloff was last-response-wins: with many requests in flight, a 200
  that *started* before a 429 could finish after it and clear the refusal the
  429 had just established, releasing the queue into a host asking us to stop.
  A success now only clears a cooloff established before that request began.
- A cancelled sweep left its pacing behind. Spacing reservations were tracked as
  a single "next slot" cursor, so an aborted request could only give back the
  most recent one; the rest kept delaying whatever asked that host next, in a
  long-lived server across unrelated sweeps. Reservations are now held as a
  cancellable list, and only a request that actually started paces the next one.
- Non-numeric values for the host limit and cooloff variables silently disabled
  those limits rather than falling back to the default: `Number("nonsense")` is
  `NaN` and every comparison against `NaN` is false, so the guard never fired.

## [0.2.0] - 2026-08-30

### Security

- Centralized SSRF guards (`safeUrl`) on outbound fetches; redirect targets
  re-validated in `httpFetch`.
- `render_report` path sandbox under `BJS_REPORT_DIR` (or system temp); traversal
  and symlink escapes rejected; `BJS_REPORT_ALLOW_ARBITRARY=1` opts into explicit
  paths.
- Per-tool rate limits and a 2MB default cap on tool result JSON.
- MCP stdio mode disables browser-based search backends (Chrome CDP, OpenSERP)
  for `find_jobs`.

### Changed

- `sweep_results` returns `isError: true` for unknown, missing, and expired sweep
  IDs.
- Sweep IDs are full UUIDv4; completed sweeps expire after 24h (`BJS_SWEEP_TTL_MS`).
- Server version read from `package.json` instead of a hardcoded string.
- All 16 tools advertise MCP annotations (`readOnlyHint`, `destructiveHint`,
  `openWorldHint`).
- Long-running tools use a shared `guarded()` wrapper (rate limits, errors,
  optional progress, cancellation via client abort signal).

### Fixed

- README and server instructions no longer claim the process stores nothing;
  document sweep memory, report files, and learned boards.

[0.4.0]: https://github.com/elearningplugins/briansjobsearch-mcp/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/elearningplugins/briansjobsearch-mcp/releases/tag/v0.2.0
