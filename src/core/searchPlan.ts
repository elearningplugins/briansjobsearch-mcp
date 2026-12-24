import { adjacentRoles, baseTitle } from "./roleSynonyms.js";
import { buildQueries, resolveSources } from "./queries.js";
import { BOARD_SOURCES, type BoardSource } from "./expandBoards.js";
import type { FindJobsInput } from "./types.js";
import { catalogSliceRows, UNFILTERED_SLICE_MAX } from "./catalog.js";
import { normalizeSources } from "./sources.js";

/** The plan's line about its catalog step, which a sweep plan drops because the sweep reads that catalog itself. */
export const CATALOG_GUIDANCE =
  "Run the `catalog` slice alongside these searches, not after them: it names board tokens outright, where search only reveals the ones that happen to rank. It is a partial list of employers and says so, which is why the searches still matter.";

/** Where a plan stops, which a sweep plan drops because a sweep is for every job. */
export function stopGuidance(limit: number): string {
  return `Stop once you have ${limit} verified postings, or once the priority-1 and priority-2 searches are exhausted. When the user wants as many as possible, keep going past that, raise \`limit\`, and offer a full sweep.`;
}

/** Precise searches a plan carries: more than a caller will run, and each costs bytes in the reply; one widened role used to plan 624. */
export const MAX_PLANNED_SEARCHES = 60;
/** Board-discovery sweeps a plan carries. */
export const MAX_PLANNED_DISCOVERY = 40;

export interface PlannedSearch {
  /**
   * The query to run. When `allowed_domains` is set this carries no `site:`
   * clause — the domain restriction belongs in the parameter, which is enforced
   * before ranking rather than matched as text.
   */
  query: string;
  /**
   * Domains to restrict the search to, for tools that take a domain filter
   * (Claude Code's WebSearch `allowed_domains`, and most search APIs).
   * Undefined for the generic career-page sweeps, whose wildcard patterns
   * cannot be expressed as a domain list.
   */
  allowed_domains?: string[];
  /** The same search with the `site:` clause inline, for tools with no domain filter. */
  site_query: string;
  source: string;
  label: string;
  /** 1 = run first. Ordered by how reliably the platform yields real postings. */
  priority: number;
  /** The same search as a clickable Google URL, with Google's recency filter. */
  google_url: string;
  authoritative_timestamp: boolean;
  /**
   * A deliberately broad sweep run to find *boards* rather than jobs. Judge it
   * by how many distinct companies it turns up; feed every URL to
   * expand_boards, and do not discard its hits for looking stale or off-title.
   */
  board_discovery?: boolean;
}

/**
 * The catalog slice to read alongside the searches.
 *
 * Stated in the payload for the same reason expand_boards is: guidance read at
 * the top of a session gets crowded out, and this decision is made here.
 */
export interface PlannedCatalog {
  tool: "catalog_boards";
  filter: {
    sources: string[];
    country?: string;
    industry?: string;
    include_unclassified?: boolean;
    limit: number;
    offset: number;
  };
  why: string;
  then: string;
}

export interface SearchPlan {
  /** The precise, quoted-title searches: one per role x source. */
  searches: PlannedSearch[];
  /**
   * Broad sweeps to run *first*, whose job is finding boards rather than jobs.
   *
   * Kept separate from `searches` because they are judged differently: by how
   * many distinct companies they reveal, never by how good the hits look. A
   * stale, off-title hit is a complete success here — it names a board, and
   * expand_boards reads everything that board posted today.
   */
  board_discovery: PlannedSearch[];
  /** Precise searches planned but left out past MAX_PLANNED_SEARCHES, lowest priority first; absent when none were. */
  omitted_searches?: number;
  /** Board-discovery sweeps left out past MAX_PLANNED_DISCOVERY. */
  omitted_discovery?: number;
  /** The catalog slice to read in parallel with the searches; absent when the catalog is off or holds none of the named sources. */
  catalog?: PlannedCatalog;
  /**
   * The step that comes after running these searches, stated in the payload
   * rather than only in the tool description.
   *
   * Skipping expand_boards is the single most expensive mistake available here:
   * it silently costs every posting published today, and the result still looks
   * like a successful search. Guidance read at the top of a session gets
   * crowded out; guidance that arrives with the searches lands at the moment
   * the decision is actually made.
   */
  next_step: {
    tool: string;
    /** What to do before anything else. */
    first: string;
    why: string;
    then: string;
  };
  /**
   * Titles adjacent to the ones asked for, which the caller may want to search
   * as well. Suggested rather than applied: each extra title is a whole extra
   * round of searches, so widening here is a real cost and stays the caller's
   * call. (expand_boards widens for free and does it automatically.)
   */
  suggested_adjacent_roles: string[];
  instructions: {
    target_results: number;
    freshness_hours: number;
    deduplicate: boolean;
    open_direct_job_pages: boolean;
    ignore_aggregators: boolean;
    verify_still_live: boolean;
    prefer_employer_ats_over_repost: boolean;
  };
  guidance: string[];
}

/** Google's recency parameter, matching what briansjobsearch.com emits. */
export function googleTimeParam(hours: number): string {
  // 0 means "no window" everywhere else (verify_jobs, filterFreshness), so it
  // must not fall through to qdr:h — the tightest filter Google offers.
  if (hours <= 0) return "";
  if (hours <= 1) return "&tbs=qdr:h";
  if (hours <= 4) return "&tbs=qdr:h4";
  if (hours <= 12) return "&tbs=qdr:h12";
  if (hours <= 24) return "&tbs=qdr:d";
  if (hours <= 48) return "&tbs=qdr:h48";
  if (hours <= 72) return "&tbs=qdr:h72";
  if (hours <= 24 * 7) return "&tbs=qdr:w";
  if (hours <= 24 * 31) return "&tbs=qdr:m";
  return "&tbs=qdr:y";
}

/**
 * Platforms that publish an authoritative timestamp come first, then the rest of
 * the named ATS registry, then the generic career-page sweeps, which are the
 * noisiest.
 */
function priorityFor(slug: string, structured: boolean): number {
  if (structured) return 1;
  if (["careers-pages", "jobs-subdomain", "other-pages", "other-ats"].includes(slug)) return 3;
  return 2;
}

/**
 * Builds the search plan without running it. This is the cheap, sturdy half of
 * the methodology: the value BJS holds is knowing *which* searches to run, and a
 * host AI with its own web search can execute them far more reliably than a
 * scraper can.
 */
/**
 * The shortest meaningful word of a role — "QA" from "Senior QA Engineer".
 * Board-discovery sweeps want the widest term available, not the whole title.
 */
const SWEEP_STOPWORDS = new Set(["in", "of", "and", "the", "for", "a", "an", "on", "at", "to", "with"]);

function coreTerm(role: string): string {
  // An acronym the writer capitalised — QA, SDET, ML — is the best sweep term
  // there is: short, specific, and present in titles that share no other word.
  // Read it from the original casing, since lowercasing destroys the signal.
  const acronym = role
    .split(/[^A-Za-z0-9]+/)
    .find((word) => word.length >= 2 && word.length <= 5 && word === word.toUpperCase() && /[A-Z]/.test(word));
  if (acronym) return acronym.toLowerCase();

  const words = baseTitle(role)
    .split(/\s+/)
    .filter((word) => word && !SWEEP_STOPWORDS.has(word));
  if (!words.length) return "";
  // Otherwise the shortest real word, which is the most general one: "Software
  // Engineer in Test" sweeps on "test", not on "in".
  return words.reduce((best, word) => (word.length < best.length ? word : best));
}

/**
 * Broad sweeps whose job is finding *boards*, not jobs.
 *
 * Board discovery and job discovery are different problems, and the precise
 * quoted title that is right for the second is wrong for the first. An exact
 * phrase can only ever return boards whose posting titles contain that phrase —
 * `"Software Engineer in Test"` cannot match "Software **Development** Engineer
 * in Test", and no QA phrase at all matches "Playwright Specialist Sales
 * Engineer". A bare term matches all of them.
 *
 * That matters only because of what happens next: one hit on a board is enough,
 * since expand_boards then reads that company's entire board with authoritative
 * timestamps. So these sweeps are measured by *how many distinct boards* they
 * turn up, never by how good the individual hits look. Measured against five
 * precise QA queries on Greenhouse, two bare sweeps found eight boards the
 * precise ones missed, carrying real jobs the precise ones never saw.
 *
 * Run on every non-aggregator platform. On Greenhouse, Lever and Ashby a single
 * hit expands into that company's whole board; elsewhere it is just one posting
 * to verify, which is still one posting the precise titles would have missed.
 */
function discoverySweeps(input: FindJobsInput, freshnessHours: number): PlannedSearch[] {
  const terms = [...new Set(input.roles.map(coreTerm).filter(Boolean))];
  // Every default platform, not only the board-publishing three. A bare term is
  // the only thing that finds a posting whose title shares no word with the
  // role asked for, and that is as true on Workday or Rippling as on Greenhouse
  // — the difference is only what happens next: a Greenhouse hit expands into a
  // whole board, while the others must be verified posting by posting.
  const sources = resolveSources(input.sources).filter((s) => !s.aggregator);
  const tail = [input.remote === false ? "" : "remote", input.location ?? ""].filter(Boolean).join(" ");

  const sweeps: PlannedSearch[] = [];
  const seen = new Set<string>();
  // Platform by platform, every role on each, so the cap cuts the last platforms for every role rather than every platform for the last role: three roles once left "marketing" with no discovery at all.
  for (const source of sources) {
    for (const term of terms) {
      const domains = source.domains.length ? source.domains.map((d) => d.split("/")[0]) : undefined;
      const bare = `${term} ${tail}`.trim();
      // Different titles collapse to the same core term far more often than not
      // ("QA Engineer" and "Senior QA Automation Engineer" both give "qa").
      if (seen.has(`${source.slug}:${bare}`)) continue;
      seen.add(`${source.slug}:${bare}`);
      sweeps.push({
        query: domains ? bare : `${bare} ${source.siteClause}`.trim(),
        allowed_domains: domains,
        site_query: `${bare} ${source.siteClause}`.trim(),
        source: source.slug,
        label: `${source.label} — board discovery`,
        // Ahead of everything: these are cheap and they set up expand_boards.
        priority: 0,
        google_url:
          `https://www.google.com/search?q=${encodeURIComponent(`${bare} ${source.siteClause}`.trim())}` +
          googleTimeParam(freshnessHours),
        authoritative_timestamp: Boolean(source.structured),
        board_discovery: true,
      });
    }
  }
  // Board-publishing platforms first: one hit there is worth a whole board,
  // while a hit anywhere else is worth exactly one posting.
  return sweeps.sort((a, b) => Number(b.authoritative_timestamp) - Number(a.authoritative_timestamp));
}

/** The catalog slice read when the caller names no sources: the platforms that publish a real timestamp, then Zoho's authoritative day. */
const DEFAULT_CATALOG_SOURCES: readonly BoardSource[] = ["ashby", "greenhouse", "lever", "zoho"];

/** The catalog step, or undefined when there is none: catalog off, or no named source expand_boards can read, since an empty source list would select every row. */
function plannedCatalog(input: FindJobsInput): PlannedCatalog | undefined {
  if (input.use_catalog === false) return undefined;
  const named = normalizeSources(input.sources);
  const asked = named ? new Set(named) : null;
  // Every platform expand_boards reads, not a fixed four: Workday has thousands of catalog rows and was reported absent.
  const sources = asked ? BOARD_SOURCES.filter((s) => asked.has(s)) : [...DEFAULT_CATALOG_SOURCES];
  if (!sources.length) return undefined;

  const country = input.catalog_country?.trim() || undefined;
  const industry = input.catalog_industry?.trim() || undefined;
  // The automatic sweep keeps unclassified boards unless told otherwise and catalog_boards drops them, so the step states the policy outright.
  const classified = country || industry ? { include_unclassified: input.catalog_include_unclassified ?? true } : {};
  const filter = { sources, ...(country ? { country } : {}), ...(industry ? { industry } : {}), ...classified };
  const total = catalogSliceRows({ ...filter, include_unclassified: filter.include_unclassified ?? false }).length;
  // A slice with no board in it is no step at all, whether a filter emptied it or the catalog holds none for the platform, as for Apple.
  if (!total) return undefined;
  // Stated, because a caller comparing this with a sweep would otherwise read the difference as missing boards.
  const scope = asked
    ? ""
    : " With no `sources` named, this step reads only the four platforms that publish a real timestamp (Ashby, Greenhouse, Lever and Zoho): a narrower slice than a full sweep, which reads every platform.";
  // The broad-paging guard, explained where it applies, so a null next_offset is not mistaken for the end of the slice.
  const guard =
    !industry && total > UNFILTERED_SLICE_MAX
      ? ` This slice is ${total} boards with no \`industry\`, so catalog_boards serves its first page only and returns \`next_offset: null\`; add \`industry\`, or pass \`allow_unfiltered: true\`, to page on.`
      : "";

  return {
    tool: "catalog_boards",
    filter: { ...filter, limit: 50, offset: 0 },
    why: `There is no global "search Ashby for QA" API: every one of these platforms publishes one board per company, so a role only reaches an ATS once something reveals which board tokens exist. catalog_boards ships that token list, so run this slice in parallel with the searches rather than after them. It is a partial list of employers — search is how you reach the ones it does not know.${scope}`,
    then: `Pass the returned \`boards\` straight to expand_boards with your roles and freshness_hours, then page with \`next_offset\` until you have enough jobs or run out of budget. Add \`industry\` and \`country\` to narrow a slice that is too broad — a whole platform is thousands of boards. Never report a slice as the number of jobs that exist; the response says how big it was and which page you read.${guard}`,
  };
}

export function buildSearchPlan(input: FindJobsInput): SearchPlan {
  const plan = buildFullPlan(input);
  const omittedSearches = Math.max(0, plan.searches.length - MAX_PLANNED_SEARCHES);
  const omittedDiscovery = Math.max(0, plan.board_discovery.length - MAX_PLANNED_DISCOVERY);
  if (!omittedSearches && !omittedDiscovery) return plan;
  return {
    ...plan,
    // Both lists are already in priority order, so the cut drops the least reliable platforms and the furthest adjacent titles.
    searches: sourceMajor(plan.searches).slice(0, MAX_PLANNED_SEARCHES),
    board_discovery: plan.board_discovery.slice(0, MAX_PLANNED_DISCOVERY),
    ...(omittedSearches ? { omitted_searches: omittedSearches } : {}),
    ...(omittedDiscovery ? { omitted_discovery: omittedDiscovery } : {}),
    guidance: [
      `This plan left out ${omittedSearches} lower-priority search(es) and ${omittedDiscovery} discovery sweep(s) to stay runnable. ` +
        "Fewer roles or sources give a complete plan; the background sweep and expand_boards are not limited by this cut.",
      ...plan.guidance,
    ],
  };
}

/** Every title on the best platforms before any title on a worse one, so a cut drops platforms rather than whole roles. */
function sourceMajor(searches: PlannedSearch[]): PlannedSearch[] {
  const rank = new Map<string, number>();
  for (const search of searches) if (!rank.has(search.source)) rank.set(search.source, rank.size);
  return [...searches].sort((a, b) => a.priority - b.priority || rank.get(a.source)! - rank.get(b.source)!);
}

function buildFullPlan(input: FindJobsInput): SearchPlan {
  const freshnessHours = input.freshness_hours ?? 24;
  const sources = new Map(resolveSources(input.sources).map((s) => [s.slug, s]));

  const searches: PlannedSearch[] = buildQueries({ ...input, freshness_hours: freshnessHours })
    .map((query) => {
      const source = sources.get(query.source);
      const structured = Boolean(source?.structured);
      // A domain list beats a site: clause: it is enforced rather than matched
      // as text, so it yields more results, no off-domain noise, and none of the
      // very old high-authority pages a text match drags in.
      const domains = source?.domains.length ? source.domains.map((d) => d.split("/")[0]) : undefined;
      const withoutSiteClause = source
        ? query.query.replace(source.siteClause, "").replace(/\s+/g, " ").trim()
        : query.query;

      return {
        query: domains ? withoutSiteClause : query.query,
        allowed_domains: domains,
        site_query: query.query,
        source: query.source,
        label: source?.label ?? query.source,
        priority: priorityFor(query.source, structured),
        google_url:
          `https://www.google.com/search?q=${encodeURIComponent(query.query)}` + googleTimeParam(freshnessHours),
        authoritative_timestamp: structured,
      };
    })
    .sort((a, b) => a.priority - b.priority);

  const catalog = plannedCatalog(input);
  return {
    searches,
    board_discovery: discoverySweeps(input, freshnessHours),
    catalog,
    next_step: {
      tool: "expand_boards",
      first:
        "Run the `board_discovery` sweeps before the precise `searches`. They are broad on purpose and exist to reveal which companies are hiring on expandable ATS platforms (Greenhouse, Lever, Ashby, Zoho Recruit, and the rest marked structured); a stale or off-title hit is still a board, and that is all expand_boards needs.",
      why:
        "Pass every URL these searches return — including the stale ones — to expand_boards before verifying. " +
        "Search engines rank on accumulated links, so a posting published today is effectively invisible to them, " +
        "while the company that published it ranks fine. expand_boards reads the whole board " +
        "with authoritative timestamps, which is the only way to see same-day postings. " +
        "A stale hit is not a dead end, it is a pointer to a board — including any `*.zohorecruit.com` URL.",
      then:
        "Send what expand_boards returns, plus any URLs for platforms it could not expand, to verify_jobs " +
        "for liveness and dedupe. Then render_report to produce the HTML report for the user.",
    },
    suggested_adjacent_roles: adjacentRoles(input.roles ?? [], input.role_breadth ?? "broad"),
    instructions: {
      target_results: input.limit ?? 25,
      freshness_hours: freshnessHours,
      deduplicate: true,
      open_direct_job_pages: true,
      ignore_aggregators: true,
      verify_still_live: true,
      prefer_employer_ats_over_repost: true,
    },
    guidance: [
      "Run everything in `board_discovery` first and treat them differently from the rest: they are deliberately broad, and their job is to reveal which *companies* are hiring on Greenhouse, Lever, Ashby and the other expandable platforms — not to return good jobs. Judge them by how many distinct boards they surface. Never discard one of their hits for looking stale or off-title; a stale hit is still a board, and expand_boards will read everything that board posted today.",
      ...(catalog ? [CATALOG_GUIDANCE] : []),
      "After running these searches, pass every URL you collected to expand_boards — stale results included. That step is not optional: it is what finds jobs posted today, which no search engine can rank yet. Then verify_jobs, then render_report.",
      "Zoho Recruit is expandable the same way Greenhouse, Lever and Ashby are: any `*.zohorecruit.com` hit (including a stale or closed requisition) is a pointer to the employer Careers portal. Pass it to expand_boards — do not stop at the single posting Google ranked, and do not rely on title-only `site:zohorecruit.com` for same-day roles. Prefer `site:{subdomain}.zohorecruit.com` once you have a portal pointer; use industry-copy sweeps on `site:zohorecruit.com` when the employer is still unknown.",
      `Run these searches with your own web search tool, highest priority first, one per ATS platform, targeting the last ${freshnessHours} hours.`,
      "If your search tool takes a domain filter (Claude Code's WebSearch calls it `allowed_domains`), pass `query` together with `allowed_domains`. That measurably beats putting `site:` in the text: the filter is enforced before ranking, so it returns roughly twice as many usable results, no off-domain noise, and none of the years-old high-authority pages a text match drags in. Fall back to `site_query` only if your tool has no domain filter.",
      'Ask the search for each result\'s age, then use it only to throw candidates away. Appending something like "For each result, report its page_age and how many days ago it was published" to the query gets ages back for most results, because the underlying search returns a `page_age` field that structured results usually drop.',
      'Treat that age as a floor, not a measurement: it is the last crawl, not the publication. Measured against authoritative ATS timestamps it understated age every time — "3 days" was really 11, "48 days" was really 73. So a small age proves nothing and still has to be verified, while a large one is decisive: every candidate reported older than ~130 days turned out to be dead. Discard the old ones before spending a fetch on them, and never report these ages to the user as the posting date.',
      "Open the promising postings directly rather than trusting the search snippet — the snippet often lags the posting.",
      "Discard anything that 404s, redirects to a board root, or says it is no longer accepting applications. A dead link is worse than one fewer job.",
      "Where the same job appears on both an aggregator and the employer's own ATS, keep the ATS link — that is where the person should apply.",
      "Deduplicate on the apply URL first, then on company plus title.",
      "Only trust a posted date you read from the posting itself. If you cannot establish one, say the date is unknown rather than implying the job is fresh.",
      'Never try to *constrain* the search by date — that is different from asking it to report ages. Recency operators are unreliable or ignored: the literal phrase "posted in the past 24 hours" acts as a relevance constraint and made results markedly older, the current year is inert for job postings, and negative terms, `after:` and `inurl:` are frequently dropped. Ask for ages, filter them yourself, and enforce every exclusion on the results rather than in the query.',
      stopGuidance(input.limit ?? 25),
    ],
  };
}
