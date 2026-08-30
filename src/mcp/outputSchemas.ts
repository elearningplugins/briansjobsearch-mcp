import { z } from "zod";

/** Shared job object shape for tool output schemas. */
export const jobOutputShape = {
  id: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  posted_at: z.string().nullable(),
  freshness_confidence: z.enum(["high", "medium", "low"]),
  source: z.string(),
  apply_url: z.string(),
  snippet: z.string(),
  salary: z.string().nullable(),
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
  searches: z.array(z.object(plannedSearchShape)),
  board_discovery: z.array(z.object(plannedSearchShape)),
  catalog: z.object({
    tool: z.string(),
    filter: z.object({
      sources: z.array(z.string()),
      limit: z.number(),
      offset: z.number(),
    }),
    why: z.string(),
    then: z.string(),
  }),
  next_step: z.object({
    tool: z.string(),
    first: z.string(),
    why: z.string(),
    then: z.string(),
  }),
  suggested_adjacent_roles: z.array(z.string()),
  instructions: z.object({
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
  active_sweeps: z.array(z.string()).optional(),
  sweep_filter_contract: z.record(z.unknown()).optional(),
};

export const verifyJobsOutputSchema = {
  jobs: z.array(z.object(jobOutputShape).passthrough()),
  rejected: z.array(z.object({ url: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
  meta: z.object({
    submitted: z.number(),
    after_dedupe: z.number(),
    after_freshness: z.number(),
    after_liveness: z.number(),
    returned: z.number(),
    elapsed_ms: z.number(),
  }),
};

export const expandBoardsOutputSchema = {
  jobs: z.array(z.object(jobOutputShape).passthrough()),
  warnings: z.array(z.string()),
  meta: z.object({
    boards: z.array(z.object({
      source: z.string(),
      token: z.string(),
      postings: z.number(),
      fresh: z.number(),
      reachable: z.boolean(),
    })),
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
  boards: z.array(z.object({ source: z.string(), token: z.string() })),
  catalog_exported: z.string().optional(),
  rows: z.array(z.record(z.unknown())).optional(),
  total: z.number(),
  limit: z.number().nullable().optional(),
  offset: z.number().nullable().optional(),
  next_offset: z.number().nullable().optional(),
  warnings: z.array(z.string()).optional(),
  industries: z.array(z.object({ industry: z.string(), boards: z.number() })).optional(),
  catalog: z.record(z.unknown()).optional(),
  complete: z.boolean().optional(),
  catalog_version: z.string().optional(),
  next_step: z.string().optional(),
};
