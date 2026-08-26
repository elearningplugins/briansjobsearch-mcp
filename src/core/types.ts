export type FreshnessConfidence = "high" | "medium" | "low";

export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  posted_at: string | null;
  freshness_confidence: FreshnessConfidence;
  /** Slug of the ATS the posting lives on, e.g. "greenhouse", "lever", "web". */
  source: string;
  apply_url: string;
  snippet: string;
  /**
   * Pay as the posting states it, verbatim — "$135,000-$170,000", "€70K - €95K",
   * "$35 - $42 per hour". Null when the posting does not say. Never inferred or
   * estimated: a wrong salary is worse than no salary.
   */
  salary: string | null;
}

export interface FindJobsInput {
  roles: string[];
  keywords?: string[];
  location?: string;
  remote?: boolean;
  freshness_hours?: number;
  seniority?: string;
  sources?: string[];
  exclude?: string[];
  limit?: number;
  /**
   * Read the whole board behind every Greenhouse, Lever and Ashby hit. Default
   * true, and it is what lets a run see postings published today — search
   * ranking cannot. Set false only to reproduce a search-only result.
   */
  expand_boards?: boolean;
}

export interface FindJobsMeta {
  queried_sources: string[];
  provider: string;
  counts: {
    raw_hits: number;
    after_dedupe: number;
    after_freshness: number;
    after_liveness: number;
    returned: number;
  };
  elapsed_ms: number;
}

export interface FindJobsResult {
  jobs: Job[];
  warnings: string[];
  meta: FindJobsMeta;
}

/** A single result from a search provider, before enrichment. */
export interface RawHit {
  url: string;
  title: string;
  snippet: string;
  /** Source slug the query targeted; enrichment may correct it. */
  source: string;
  /** Timestamp the provider claims, if any. Never trusted as authoritative. */
  provider_date?: string | null;
}
