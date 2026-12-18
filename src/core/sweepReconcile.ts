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
    // The sweep never checks links, so what verify_jobs found about this one stays with it.
    const merged = job.link_status && !match?.link_status && match ? { ...match, link_status: job.link_status } : match;
    if (!merged || merged === job || JSON.stringify(merged) === JSON.stringify(job)) return job;
    updated++;
    return merged;
  });
  return { jobs: out, updated };
}
