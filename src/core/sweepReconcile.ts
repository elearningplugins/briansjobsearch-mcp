import { normalizeUrl } from "./normalize.js";
import type { Job } from "./types.js";

/** Keeps each job the caller passed as passed, links and link status included, and fills in only pay the sweep's final copy of that exact link found later; anything matched only by label is a different requisition. */
export function reconcileWithSweep(jobs: Job[], final: Job[]): { jobs: Job[]; updated: number } {
  const byUrl = new Map<string, Job>();
  for (const job of final) {
    const key = normalizeUrl(job.apply_url);
    if (!byUrl.has(key)) byUrl.set(key, job);
  }
  let updated = 0;
  const out = jobs.map((job) => {
    const match = byUrl.get(normalizeUrl(job.apply_url));
    // Pay the caller already states, or that the sweep never found, leaves the job untouched.
    if (!match?.salary || job.salary) return job;
    updated++;
    return { ...job, salary: match.salary };
  });
  return { jobs: out, updated };
}
