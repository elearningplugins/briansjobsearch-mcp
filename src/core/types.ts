export type FreshnessConfidence = "high" | "medium" | "low";

/** How a job is worked, as the platform states it. */
export type Workplace = "remote" | "hybrid" | "onsite";

export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  /**
   * How the job is worked, where the platform states it outright.
   *
   * `remote` was a boolean, so "hybrid" — which most ATSs publish as its own
   * value — had nowhere to go and collapsed into the same `false` as a
   * five-days-in-the-office job. Null when the posting does not say; never
   * inferred from anything but the platform's own field or an explicit word in
   * the location text.
   */
  workplace?: Workplace | null;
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
  /**
   * How far role widening reaches on the catalog leg: "near" or "broad".
   * Defaults to broad, which is what widening has always done.
   */
  role_breadth?: "near" | "broad";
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
  /**
   * Read the shipped catalog and the cross-company platform indexes as well as
   * the boards search hits reveal. Default true. On plan_search, false also
   * skips the default full_sweep background crawl (search-only).
   */
  use_catalog?: boolean;
  /** How long the catalog sweep may spend, in milliseconds. Default 12000. */
  catalog_budget_ms?: number;
  /**
   * How long the cross-company index leg may spend, in milliseconds. Default
   * 8000 (VENDOR_BUDGET_MS).
   *
   * The request cap bounds how many requests it makes, not how long they take,
   * and this leg runs inside the caller's deadline like the sweep does.
   */
  vendor_budget_ms?: number;
  /** Dataset country to narrow the catalog slice to, e.g. "united states". */
  catalog_country?: string;
  /** Dataset industry to narrow the catalog slice to, e.g. "computer software". */
  catalog_industry?: string;
  /**
   * Start an exhaustive catalog sweep automatically and include adjacent titles
   * in the search plan. Default true for plan_search; the budgeted 12s catalog
   * sample in find_jobs is skipped when this is on — poll sweep_results instead.
   */
  full_sweep?: boolean;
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
  /**
   * What the catalog sweep read, when one ran. Reported so a caller can say
   * "50 of 2,477 catalogued boards" rather than implying the platform was
   * searched.
   */
  /** The cross-company platform indexes leg, when it ran. */
  vendor?: {
    queries: number;
    platforms: string[];
    elapsed_ms: number;
    /** False when the budget or the request cap left titles unsearched. */
    exhausted: boolean;
    jobs_found: number;
  };
  catalog?: {
    boards_read: number;
    slice_total: number;
    pages: number;
    exhausted: boolean;
    jobs_found: number;
    elapsed_ms: number;
  };
  /**
   * The Wellfound role-page leg, when it ran.
   *
   * `rate_limited` is the one a caller must not read past: it means discovery
   * stopped early, so what came back is partial rather than all Wellfound had.
   */
  wellfound?: {
    pages_read: number;
    urls_found: number;
    jobs_found: number;
    rate_limited: boolean;
    elapsed_ms: number;
  };
  /** When full_sweep started a background catalog read. Poll sweep_results. */
  sweep?: {
    id: string;
    status: string;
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
