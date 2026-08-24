import { buildQueries } from "./queries.js";
import { resolveSources } from "./queries.js";
import type { FindJobsInput } from "./types.js";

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
}

export interface SearchPlan {
  searches: PlannedSearch[];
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
export function buildSearchPlan(input: FindJobsInput): SearchPlan {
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
          `https://www.google.com/search?q=${encodeURIComponent(query.query)}` +
          googleTimeParam(freshnessHours),
        authoritative_timestamp: structured,
      };
    })
    .sort((a, b) => a.priority - b.priority);

  return {
    searches,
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
      `Run these searches with your own web search tool, highest priority first, one per ATS platform, targeting the last ${freshnessHours} hours.`,
      "If your search tool takes a domain filter (Claude Code's WebSearch calls it `allowed_domains`), pass `query` together with `allowed_domains`. That measurably beats putting `site:` in the text: the filter is enforced before ranking, so it returns roughly twice as many usable results, no off-domain noise, and none of the years-old high-authority pages a text match drags in. Fall back to `site_query` only if your tool has no domain filter.",
      "Ask the search for each result's age, then use it only to throw candidates away. Appending something like \"For each result, report its page_age and how many days ago it was published\" to the query gets ages back for most results, because the underlying search returns a `page_age` field that structured results usually drop.",
      "Treat that age as a floor, not a measurement: it is the last crawl, not the publication. Measured against authoritative ATS timestamps it understated age every time — \"3 days\" was really 11, \"48 days\" was really 73. So a small age proves nothing and still has to be verified, while a large one is decisive: every candidate reported older than ~130 days turned out to be dead. Discard the old ones before spending a fetch on them, and never report these ages to the user as the posting date.",
      "Open the promising postings directly rather than trusting the search snippet — the snippet often lags the posting.",
      "Discard anything that 404s, redirects to a board root, or says it is no longer accepting applications. A dead link is worse than one fewer job.",
      "Where the same job appears on both an aggregator and the employer's own ATS, keep the ATS link — that is where the person should apply.",
      "Deduplicate on the apply URL first, then on company plus title.",
      "Only trust a posted date you read from the posting itself. If you cannot establish one, say the date is unknown rather than implying the job is fresh.",
      "Never try to *constrain* the search by date — that is different from asking it to report ages. Recency operators are unreliable or ignored: the literal phrase \"posted in the past 24 hours\" acts as a relevance constraint and made results markedly older, the current year is inert for job postings, and negative terms, `after:` and `inurl:` are frequently dropped. Ask for ages, filter them yourself, and enforce every exclusion on the results rather than in the query.",
      `Stop once you have ${input.limit ?? 25} verified postings, or once the priority-1 and priority-2 searches are exhausted.`,
    ],
  };
}
