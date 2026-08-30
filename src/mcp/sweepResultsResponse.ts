import type { SweepView } from "../core/sweepJobs.js";
import { errorResult, jsonByteSize, structuredResult } from "./toolResult.js";

export interface SweepResultsStructuredOptions {
  since?: number;
  next_step: string;
  /** Test seam — default reads BJS_MAX_TOOL_RESULT_BYTES. */
  max_bytes?: number;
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
    const payload = { ...view, jobs, next_step };
    if (jsonByteSize(payload) <= limit) {
      return structuredResult(payload as Record<string, unknown>);
    }
    jobs = jobs.slice(0, Math.max(1, Math.floor(jobs.length / 2)));
    next_step =
      `${opts.next_step} Showing ${jobs.length} of ${view.jobs.length} new job(s) in this page; ` +
      `call again with since: ${baseSince + jobs.length} for the rest.`;
  }

  const minimal = { ...view, jobs: [] as SweepView["jobs"], next_step: opts.next_step };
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
