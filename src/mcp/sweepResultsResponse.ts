import type { Job } from "../core/types.js";
import type { SweepView } from "../core/sweepJobs.js";
import { errorResult, jsonByteSize, structuredResult } from "./toolResult.js";

export interface SweepResultsStructuredOptions {
  since?: number;
  next_step: string;
  /** Test seam — default reads BJS_MAX_TOOL_RESULT_BYTES. */
  max_bytes?: number;
}

function buildPayload(
  view: SweepView,
  jobs: Job[],
  next_step: string,
  baseSince: number,
): Omit<SweepView, "cursors"> & { next_step: string; search_id: string } {
  const paginated = jobs.length < view.jobs.length;
  // Resumed from the slot the last shown job occupies, not from a count of the jobs shown.
  const lastShown = view.cursors[jobs.length - 1];
  const next_cursor = paginated && lastShown !== undefined ? lastShown + 1 : view.next_cursor;
  const { cursors, ...rest } = view;
  // `search_id` is the same value under the name a comprehensive run uses.
  return { ...rest, jobs, next_cursor, next_step, search_id: view.id };
}

/** Build a schema-valid sweep_results payload that fits under the byte cap. */
export function sweepResultsStructured(
  view: SweepView,
  opts: SweepResultsStructuredOptions,
) {
  const limit = opts.max_bytes ?? Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);
  const baseSince = opts.since ?? 0;
  let jobs = view.jobs;
  let next_step = opts.next_step;

  while (jobs.length > 0) {
    const payload = buildPayload(view, jobs, next_step, baseSince);
    if (jsonByteSize(payload) <= limit) {
      return structuredResult(payload as unknown as Record<string, unknown>);
    }
    if (jobs.length === 1) {
      jobs = [];
      break;
    }
    jobs = jobs.slice(0, Math.floor(jobs.length / 2));
    // The same cursor buildPayload computes, not a count of jobs shown: a retired slot makes the two differ, and the instruction quoting the second sends the caller back to a job the payload already handed over.
    const resumeAt = view.cursors[jobs.length - 1];
    next_step =
      `${opts.next_step} Showing ${jobs.length} of ${view.jobs.length} new job(s) in this page; ` +
      `call again with since: ${resumeAt !== undefined ? resumeAt + 1 : view.next_cursor} for the rest.`;
  }

  const minimal = buildPayload(view, [], opts.next_step, baseSince);
  if (jsonByteSize(minimal) <= limit) {
    return structuredResult({
      ...minimal,
      next_step:
        `${opts.next_step} The result is too large to return even one job; ` +
        `narrow the sweep or raise BJS_MAX_TOOL_RESULT_BYTES.`,
    } as Record<string, unknown>);
  }

  return errorResult(
    `Sweep result exceeds ${limit} bytes. Poll with a higher since cursor or raise BJS_MAX_TOOL_RESULT_BYTES.`,
  );
}
