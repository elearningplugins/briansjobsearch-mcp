import type { Job } from "../core/types.js";
import type { SweepView } from "../core/sweepJobs.js";
import { errorResult, jsonByteSize, structuredResult } from "./toolResult.js";

export interface SweepResultsStructuredOptions {
  next_step: string;
  /** Test seam — default reads BJS_MAX_TOOL_RESULT_BYTES. */
  max_bytes?: number;
}

function buildPayload(
  view: SweepView,
  jobs: Job[],
  next_step: string,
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
export function sweepResultsStructured(view: SweepView, opts: SweepResultsStructuredOptions) {
  const limit = opts.max_bytes ?? Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);
  let jobs = view.jobs;
  let next_step = opts.next_step;

  while (jobs.length > 0) {
    const payload = buildPayload(view, jobs, next_step);
    if (jsonByteSize(payload) <= limit) {
      return structuredResult(payload as unknown as Record<string, unknown>);
    }
    if (jobs.length === 1) break;
    jobs = jobs.slice(0, Math.floor(jobs.length / 2));
    // The same cursor buildPayload computes, not a count of jobs shown: a retired slot makes the two differ, and the instruction quoting the second sends the caller back to a job the payload already handed over.
    const resumeAt = view.cursors[jobs.length - 1];
    next_step =
      `${opts.next_step} Showing ${jobs.length} of ${view.jobs.length} new job(s) in this page; ` +
      `call again with since: ${resumeAt !== undefined ? resumeAt + 1 : view.next_cursor} for the rest.`;
  }

  if (!view.jobs.length) {
    const minimal = buildPayload(view, [], opts.next_step);
    if (jsonByteSize(minimal) <= limit) return structuredResult(minimal as unknown as Record<string, unknown>);
  }

  // Nothing fits, so nothing is returned and the cursor does not move: an empty page used to carry next_cursor past every job the caller had not seen.
  const first = view.cursors[0];
  return errorResult(
    first === undefined
      ? `Sweep result exceeds ${limit} bytes. Raise BJS_MAX_TOOL_RESULT_BYTES.`
      : `The job at cursor ${first} alone exceeds ${limit} bytes, so this page cannot be returned. ` +
          `Raise BJS_MAX_TOOL_RESULT_BYTES to read it, or poll with since: ${first + 1} to skip that one job knowingly.`,
  );
}
