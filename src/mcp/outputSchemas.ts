import { z } from "zod";

/** An output object that allows undeclared fields: a plain z.object lists as additionalProperties: false, and a validating client then rejects any reply carrying a field its schema has not caught up with. */
export const open = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();

/** Shared job object shape for tool output schemas. */
export const jobOutputShape = {
  id: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  workplace: z.enum(["remote", "hybrid", "onsite"]).nullable().optional(),
  posted_at: z.string().nullable(),
  freshness_confidence: z.enum(["high", "medium", "low"]),
  source: z.string(),
  apply_url: z.string(),
  snippet: z.string(),
  salary: z.string().nullable(),
  link_status: z.enum(["confirmed", "unconfirmed", "unchecked"]).optional(),
  alternate_urls: z.array(z.string()).optional(),
};

const jobSchema = open(jobOutputShape);

const boardRefShape = {
  source: z.string(),
  token: z.string(),
};

const findJobsMetaShape = {
  queried_sources: z.array(z.string()),
  provider: z.string(),
  counts: open({
    raw_hits: z.number(),
    after_dedupe: z.number(),
    after_freshness: z.number(),
    after_liveness: z.number(),
    returned: z.number(),
    /** Returned but not liveness-checked, because the host refused the check. */
    unverified_live: z.number(),
    /** Fresh candidates left unchecked when the check budget ran out before the limit was met; absent otherwise. */
    not_checked: z.number().optional(),
  }),
  /** Exactly which returned postings those were, so a client can mark those links unconfirmed. */
  unverified_urls: z.array(z.string()),
  elapsed_ms: z.number(),
  vendor: open({
    queries: z.number(),
    platforms: z.array(z.string()),
    elapsed_ms: z.number(),
    exhausted: z.boolean(),
    truncated: z.boolean().optional(),
    matched: z.number().optional(),
    returned: z.number().optional(),
    jobs_found: z.number(),
    per_platform: z
      .record(
        z.string(),
        open({
          queries: z.number(),
          jobs: z.number(),
          exhausted: z.boolean(),
          failed: z.boolean(),
          truncated: z.boolean().optional(),
          warnings: z.array(z.string()),
        }),
      )
      .optional(),
  }).optional(),
  catalog: open({
    boards_read: z.number(),
    boards_answered: z.number().optional(),
    boards_failed: z.number().optional(),
    boards_partial: z.number().optional(),
    stopped_by: z.string().optional(),
    slice_total: z.number(),
    pages: z.number(),
    exhausted: z.boolean(),
    jobs_found: z.number(),
    elapsed_ms: z.number(),
  }).optional(),
  discovered_boards: open({}).optional(),
  wellfound: open({
    pages_read: z.number(),
    urls_found: z.number(),
    jobs_found: z.number(),
    rate_limited: z.boolean(),
    unverified_live: z.number(),
    requests: z.number(),
    elapsed_ms: z.number(),
  }).optional(),
  sweep: open({
    id: z.string(),
    status: z.string(),
  }).optional(),
  /** Jobs left off the end of this answer to fit the response size limit; absent when none were. */
  omitted_jobs: z.number().optional(),
};

const plannedSearchShape = {
  query: z.string(),
  allowed_domains: z.array(z.string()).optional(),
  site_query: z.string(),
  source: z.string(),
  label: z.string(),
  priority: z.number(),
  google_url: z.string(),
  authoritative_timestamp: z.boolean(),
  board_discovery: z.boolean().optional(),
};

export const planSearchOutputSchema = {
  searches: z.array(open(plannedSearchShape)),
  board_discovery: z.array(open(plannedSearchShape)),
  omitted_searches: z.number().optional(),
  omitted_discovery: z.number().optional(),
  catalog: open({
    tool: z.string(),
    filter: open({
      sources: z.array(z.string()),
      country: z.string().optional(),
      industry: z.string().optional(),
      include_unclassified: z.boolean().optional(),
      limit: z.number(),
      offset: z.number(),
    }),
    why: z.string(),
    then: z.string(),
  }).optional(),
  next_step: open({
    tool: z.string(),
    first: z.string(),
    why: z.string(),
    then: z.string(),
  }),
  suggested_adjacent_roles: z.array(z.string()),
  instructions: open({
    target_results: z.number(),
    freshness_hours: z.number(),
    deduplicate: z.boolean(),
    open_direct_job_pages: z.boolean(),
    ignore_aggregators: z.boolean(),
    verify_still_live: z.boolean(),
    prefer_employer_ats_over_repost: z.boolean(),
  }),
  guidance: z.array(z.string()),
  full_sweep: z.boolean(),
  sweep_id: z.string().optional(),
  sweep_status: z.string().optional(),
  sweep_rejection_reason: z.string().optional(),
  sweep_slice: open({ boards: z.number(), unclassified: z.number(), include_unclassified: z.boolean() }).optional(),
  active_sweeps: z.array(z.string()).optional(),
  sweep_filter_contract: z.record(z.string(), z.unknown()).optional(),
};

export const verifyJobsOutputSchema = {
  jobs: z.array(open(jobOutputShape)),
  rejected: z.array(open({ url: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
  meta: open({
    submitted: z.number(),
    after_dedupe: z.number(),
    after_freshness: z.number(),
    after_liveness: z.number(),
    returned: z.number(),
    blocked: z.number(),
    blocked_rate_limited: z.number(),
    requests: z.number(),
    unverified_live: z.number(),
    /** How many of those refusals were a 429, so a client can report rate limiting rather than a plain refusal. */
    unread: z.number().optional(),
    unverified_rate_limited: z.number(),
    /** Exactly which returned postings were not liveness-checked, so a client can mark those links unconfirmed. */
    unverified_urls: z.array(z.string()),
    elapsed_ms: z.number(),
  }),
};

export const expandBoardsOutputSchema = {
  jobs: z.array(open(jobOutputShape)),
  warnings: z.array(z.string()),
  meta: open({
    boards: z.array(
      open({
        source: z.string(),
        token: z.string(),
        postings: z.number(),
        fresh: z.number(),
        reachable: z.boolean(),
      }),
    ),
    // Each entry is { source, token, reason }, declared as a string map to keep the listing inside its byte budget.
    boards_partial: z.array(z.record(z.string(), z.string())).optional(),
    roles_matched: z.array(z.string()).optional(),
    boards_cached: z.number().optional(),
    boards_expanded: z.number(),
    postings_seen: z.number(),
    fresh: z.number(),
    returned: z.number(),
    elapsed_ms: z.number(),
  }),
};

export const catalogBoardsOutputSchema = {
  boards: z.array(open({ source: z.string(), token: z.string() })),
  catalog_exported: z.string().optional(),
  rows: z.array(z.record(z.string(), z.unknown())).optional(),
  total: z.number(),
  limit: z.number().nullable().optional(),
  offset: z.number().nullable().optional(),
  next_offset: z.number().nullable().optional(),
  warnings: z.array(z.string()).optional(),
  industries: z.array(open({ industry: z.string(), boards: z.number() })).optional(),
  catalog: z.array(z.record(z.string(), z.unknown())).optional(),
  complete: z.boolean().optional(),
  catalog_version: z.string().optional(),
  next_step: z.string().optional(),
};

export const findJobsOutputSchema = {
  jobs: z.array(jobSchema),
  warnings: z.array(z.string()),
  meta: open(findJobsMetaShape),
};

export const renderReportOutputSchema = {
  path: z.string(),
  jobs: z.number(),
  opened: z.boolean(),
  open_skipped_because: z.string().optional(),
  note: z.string(),
  /** Where the CSV of a sweep's boards with no full read was saved. */
  skipped_boards_file: z.string().optional(),
};

export const discoverWellfoundOutputSchema = {
  urls: z.array(z.string()),
  count: z.number(),
  pages: z.array(
    open({
      url: z.string(),
      status: z.number(),
      postings: z.number(),
      kept: z.number(),
    }),
  ),
  next_step: z.string(),
};

export const listSourcesOutputSchema = {
  sources: z.array(
    open({
      slug: z.string(),
      label: z.string(),
      searched_by_default: z.boolean(),
      authoritative_timestamp: z.boolean(),
      aggregator: z.boolean(),
    }),
  ),
  default_sources: z.array(z.string()),
  /** Every route in the registry, not only the web-search domains. */
  routes: z.array(
    open({
      id: z.string(),
      label: z.string(),
      kind: z.string(),
      output: z.string(),
      selector: z.string(),
      searched_by_default: z.boolean(),
      /** True when the route runs on a refresh cadence and `sources` cannot select it. */
      cadence_only: z.boolean(),
      /** True when only the route's own tool can start it, because `sources` cannot carry its argument. */
      caller_directed: z.boolean(),
      selectable: z.boolean(),
      call_instead: z.string().optional(),
      excluded_reason: z.string().optional(),
      filters: z.array(z.string()),
      bounds: z.string(),
      authoritative_timestamp: z.boolean(),
      aggregator: z.boolean(),
    }),
  ),
  default_routes: z.array(z.string()),
  source_tokens: z.array(z.string()),
  everything_means: z.string(),
  /** The board-discovery refresh schedule: cadence, staleness, cost, failures. */
  board_refresh: open({
    enabled: z.boolean(),
    ttl_ms: z.number(),
    stale: z.array(z.string()),
    sources: z.array(
      open({
        source: z.string(),
        current: z.boolean(),
        last_run_at: z.string().nullable(),
        age_ms: z.number().nullable(),
        ttl_ms: z.number(),
        ok: z.boolean().nullable(),
        boards: z.number().nullable(),
        requests: z.number().nullable(),
        succeeded: z.number().nullable(),
        warnings: z.array(z.string()),
      }),
    ),
    note: z.string(),
  }),
  note: z.string(),
};

export const scanSiteOutputSchema = {
  sites: z.array(
    open({
      site: z.string(),
      boards: z.array(open(boardRefShape)),
      pages_read: z.number().optional(),
      scripts_read: z.number().optional(),
      elapsed_ms: z.number().optional(),
    }),
  ),
  boards: z.array(open(boardRefShape)),
  warnings: z.array(z.string()),
  next_step: z.string(),
};

export const expandCareerPageOutputSchema = {
  jobs: z.array(jobSchema),
  warnings: z.array(z.string()),
  meta: z.array(
    open({
      url: z.string(),
      postings_seen: z.number(),
      returned: z.number(),
      pages_followed: z.number(),
      elapsed_ms: z.number(),
    }),
  ),
  next_step: z.string(),
};

export const vendorSearchOutputSchema = {
  jobs: z.array(jobSchema),
  boards: z.array(open(boardRefShape)),
  warnings: z.array(z.string()),
  meta: open({
    queries: z.number(),
    platforms: z.array(z.string()),
    elapsed_ms: z.number(),
    exhausted: z.boolean(),
    matched: z.number(),
    returned: z.number(),
    truncated: z.boolean(),
    per_platform: z
      .record(
        z.string(),
        open({
          queries: z.number(),
          jobs: z.number(),
          exhausted: z.boolean(),
          failed: z.boolean(),
          truncated: z.boolean().optional(),
          warnings: z.array(z.string()),
        }),
      )
      .optional(),
  }),
  next_step: z.string(),
};

export const deepSweepOutputSchema = {
  status: z.string(),
  /** Tools to call for the requested sources this one cannot sweep. */
  call_instead: z.array(z.string()).optional(),
  sweep_id: z.string().optional(),
  rejection_reason: z.string().optional(),
  active_sweeps: z.array(z.string()).optional(),
  next_step: z.string().optional(),
};

const sweepViewMetaShape = {
  roles: z.array(z.string()),
  boards_read: z.number(),
  slice_total: z.number(),
  phase: z.string().optional(),
  found: z.number(),
  undated: z.number().optional(),
  elapsed_ms: z.number(),
  exhaustive: z.boolean(),
  superseded: z.number(),
  duplicates: z.number(),
  merged: z.number(),
  revised: z.number().optional(),
  legs: z.array(
    open({
      leg: z.string(),
      label: z.string(),
      state: z.enum(["pending", "running", "complete", "capped", "failed", "skipped"]),
      detail: z.string().optional(),
      requests: z.number().optional(),
      candidates: z.number().optional(),
      unit: z.string().optional(),
      jobs: z.number().optional(),
      rate_limited: z.boolean().optional(),
      started_at: z.number().optional(),
      finished_at: z.number().optional(),
      elapsed_ms: z.number().optional(),
    }),
  ),
  throttled: z.record(z.string(), z.number()).optional(),
  throttle_recovered: z.record(z.string(), z.number()).optional(),
  boards_partial: z.number().optional(),
  filter_contract: z.record(z.string(), z.unknown()).optional(),
};

export const sweepResultsOutputSchema = {
  id: z.string(),
  /** The same id under the name the comprehensive-run vocabulary uses. */
  search_id: z.string(),
  status: z.string(),
  jobs: z.array(jobSchema),
  cursors: z.array(z.number()).optional(),
  error: z.string().optional(),
  warnings: z.array(z.string()),
  next_cursor: z.number(),
  revision: z.number().optional(),
  // Same shape as `jobs`, declared loosely: repeating the job schema here cost the listing over a kilobyte.
  revised: z.array(open({})).optional(),
  revised_cursors: z.array(z.number()).optional(),
  retired: z.array(z.number()).optional(),
  meta: open(sweepViewMetaShape),
  // A summary_only poll adds `summary` (new_jobs, changes, revision, warnings, poll_after_seconds); the open schema passes it without a declaration, which kept the listing inside its budget.
  next_step: z.string(),
};

export const discoverHackerNewsOutputSchema = {
  boards: z.array(open(boardRefShape)),
  warnings: z.array(z.string()),
  meta: open({
    queries: z.number(),
    succeeded: z.number(),
    comments: z.number(),
    candidates: z.number(),
    rejected: z.number(),
    elapsed_ms: z.number(),
  }),
  next_step: z.string(),
};

export const discoverBlueskyOutputSchema = {
  boards: z.array(open(boardRefShape)),
  warnings: z.array(z.string()),
  meta: open({
    feeds: z.number(),
    requests: z.number(),
    succeeded: z.number(),
    posts: z.number(),
    candidates: z.number(),
    rejected: z.number(),
    elapsed_ms: z.number(),
  }),
  next_step: z.string(),
};

export const refineSearchOutputSchema = {
  input: z.record(z.string(), z.unknown()),
  changes: z.array(z.string()),
  next_step: z.string(),
};

/** cancel_sweep: what happened to the named sweep. */
export const cancelSweepOutputSchema = {
  sweep_id: z.string(),
  outcome: z.enum(["cancelled", "not_running", "missing"]),
};
