import { jobKeys } from "./jobStream.js";
import type { Job } from "./types.js";

/** Swaps each job the caller passed for the sweep's final copy of it, so pay found after a poll reaches the report; jobs from outside the sweep pass through unchanged. */
export function reconcileWithSweep(jobs: Job[], final: Job[]): { jobs: Job[]; updated: number } {
  const byKey = new Map<string, Job>();
  for (const job of final) for (const key of jobKeys(job)) if (!byKey.has(key)) byKey.set(key, job);
  let updated = 0;
  const out = jobs.map((job) => {
    const match = jobKeys(job)
      .map((key) => byKey.get(key))
      .find((found) => found !== undefined);
    if (!match || match === job || JSON.stringify(match) === JSON.stringify(job)) return job;
    updated++;
    return match;
  });
  return { jobs: out, updated };
}
