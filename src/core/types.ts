export type FreshnessConfidence = "high" | "medium" | "low";

/** How a job is worked, as the platform states it. */
export type Workplace = "remote" | "hybrid" | "onsite";

export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  /** How the job is worked, where the platform states it outright. */
  workplace?: Workplace | null;
  posted_at: string | null;
  freshness_confidence: FreshnessConfidence;
  /** Slug of the ATS the posting lives on, e.g. "greenhouse", "lever", "web". */
  source: string;
  apply_url: string;
  snippet: string;
  /** Pay as the posting states it, verbatim — "$135,000-$170,000", "€70K - €95K", "$35 - $42 per hour". */
  salary: string | null;
  /** Set by verify_jobs: the link answered a liveness check, the host refused the check, or no check ran. */
  link_status?: LinkStatus;
  /** Other first-party postings with the same company, title and location: grouped as suspected duplicates, but possibly separate requisitions. */
  alternate_urls?: string[];
}

export type LinkStatus = "confirmed" | "unconfirmed" | "unchecked";

export interface FindJobsInput {
  roles: string[];
  keywords?: string[];
  location?: string;
  remote?: boolean;
  /** How far role widening reaches on the catalog leg: "near" or "broad". */
  role_breadth?: "near" | "broad";
  freshness_hours?: number;
  seniority?: string;
  sources?: string[];
  exclude?: string[];
  limit?: number;
  /** Read the whole board behind every Greenhouse, Lever and Ashby hit. */
  expand_boards?: boolean;
  /** Read the shipped catalog and the cross-company platform indexes as well as the boards search hits reveal. */
  use_catalog?: boolean;
  /** How long web searching may spend, in milliseconds. Default 20000, or BJS_SEARCH_BUDGET_MS. */
  search_budget_ms?: number;
  /** How long the catalog sweep may spend, in milliseconds. Default 12000. */
  catalog_budget_ms?: number;
  /** How long the cross-company index leg may spend, in milliseconds. */
  vendor_budget_ms?: number;
  /** Dataset country to narrow the catalog slice to, e.g. "united states". */
  catalog_country?: string;
  /** Dataset industry to narrow the catalog slice to, e.g. "computer software". */
  catalog_industry?: string;
  /** Keep catalog boards with no recorded country or industry when either filter is set. Default true: a missing classification is not a mismatch. */
  catalog_include_unclassified?: boolean;
  /** Start an exhaustive catalog sweep automatically and include adjacent titles in the search plan. */
  full_sweep?: boolean;
}

export interface FindJobsMeta {
  queried_sources: string[];
  provider: string;
  counts: {
    raw_hits: number;
    /** Web searches the time limit left unrun; absent when every one ran. */
    searches_not_run?: number;
    after_dedupe: number;
    after_freshness: number;
    after_liveness: number;
    returned: number;
    /** Returned but not liveness-checked, because the host refused the check. */
    unverified_live: number;
    /** Fresh candidates left unchecked when the check budget ran out before the limit was met; absent otherwise. */
    not_checked?: number;
  };
  /** Exactly which returned postings those were, so a caller can mark those links unconfirmed. */
  unverified_urls: string[];
  /** What the catalog sweep read, when one ran. */
  /** The cross-company platform indexes leg, when it ran. */
  vendor?: {
    queries: number;
    platforms: string[];
    elapsed_ms: number;
    /** False when the budget or the request cap left titles unsearched. */
    exhausted: boolean;
    /** True when the result limit cut matching postings. */
    truncated?: boolean;
    jobs_found: number;
  };
  catalog?: {
    boards_read: number;
    /** Boards still refused with HTTP 429 after retries, per platform; tried, so counted in boards_read, but unread. */
    throttled?: Record<string, number>;
    /** Boards on pages that failed outright, counted in boards_read. */
    boards_failed?: number;
    /** Boards whose own read was refused or broken, counted in boards_read. */
    boards_unreadable?: number;
    /** Boards rejected before reading because their host could not be confirmed public, counted in boards_read. */
    boards_unconfirmed?: number;
    /** Boards that answered but were read only in part. */
    boards_partial?: number;
    /** Why a budgeted sample stopped before the end of its slice. */
    stopped_by?: "enough" | "budget";
    slice_total: number;
    pages: number;
    exhausted: boolean;
    jobs_found: number;
    elapsed_ms: number;
  };
  /** The boards behind this run's search hits: how many were read, how many answered, and how many only in part. */
  discovered_boards?: { expanded: number; answered: number; partial?: number };
  /** The Wellfound role-page leg, when it ran. */
  wellfound?: {
    pages_read: number;
    urls_found: number;
    jobs_found: number;
    rate_limited: boolean;
    /** Returned but not liveness-checked, because Wellfound refused the check. */
    unverified_live: number;
    /** Network requests the leg actually issued, counted where they are sent — retries and redirect hops included. */
    requests: number;
    elapsed_ms: number;
  };
  /** When full_sweep started a background catalog read. Poll sweep_results. */
  sweep?: {
    id: string;
    status: string;
  };
  /** Jobs left off the end of this answer to fit the response size limit; absent when none were. */
  omitted_jobs?: number;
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
