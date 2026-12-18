import { normalizeUrl } from "./normalize.js";
import type { Job } from "./types.js";

/** Swaps each job the caller passed for the sweep's final copy of the same link, so pay found after a poll reaches the report; anything matched only by label is a different requisition and passes through unchanged. */
export function reconcileWithSweep(jobs: Job[], final: Job[]): { jobs: Job[]; updated: number } {
  const byUrl = new Map<string, Job>();
  for (const job of final) {
    const key = normalizeUrl(job.apply_url);
    if (!byUrl.has(key)) byUrl.set(key, job);
  }
  let updated = 0;
  const out = jobs.map((job) => {
    const match = byUrl.get(normalizeUrl(job.apply_url));
    if (!match) return job;
    // The sweep never checks links, so the status verify_jobs gave this exact link stays with it.
    const merged = job.link_status && !match.link_status ? { ...match, link_status: job.link_status } : match;
    if (merged === job || JSON.stringify(merged) === JSON.stringify(job)) return job;
    updated++;
    return merged;
  });
  return { jobs: out, updated };
}
