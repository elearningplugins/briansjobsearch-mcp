import { buildQueries } from "./queries.js";
import { resolveSources } from "./queries.js";
import type { FindJobsInput } from "./types.js";

export interface PlannedSearch {
  /** The engine query string, ready to run verbatim. */
  query: string;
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
      return {
        query: query.query,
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
      `Run these searches with your own web search tool, highest priority first. Each is already scoped to one ATS platform and to the last ${freshnessHours} hours.`,
      "Read the dates in the search results before opening anything. Most search tools mention them in their prose commentary (\"3 weeks ago\", \"April 10, 2026\") even when the structured results carry only a title and URL. Use them to discard obviously old candidates cheaply — but never report them as the posting date, because they describe when the page was crawled, not when the job went up.",
      "Open the promising postings directly rather than trusting the search snippet — the snippet often lags the posting.",
      "Discard anything that 404s, redirects to a board root, or says it is no longer accepting applications. A dead link is worse than one fewer job.",
      "Where the same job appears on both an aggregator and the employer's own ATS, keep the ATS link — that is where the person should apply.",
      "Deduplicate on the apply URL first, then on company plus title.",
      "Only trust a posted date you read from the posting itself. If you cannot establish one, say the date is unknown rather than implying the job is fresh.",
      "Do not put dates or recency words in the query. Search operators for recency are unreliable or ignored: a literal phrase like \"posted in the past 24 hours\" acts as a relevance constraint and returns markedly older results, the current year is inert for job postings, and negative terms, `after:` and `inurl:` are frequently dropped altogether. Enforce every exclusion yourself on the results instead.",
      `Stop once you have ${input.limit ?? 25} verified postings, or once the priority-1 and priority-2 searches are exhausted.`,
    ],
  };
}
