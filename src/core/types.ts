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
