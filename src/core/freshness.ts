import type { Job } from "./types.js";

export interface FreshnessOutcome {
  kept: Job[];
  /** Dropped because an authoritative timestamp put them outside the window. */
  droppedStale: Job[];
  /** Kept with posted_at: null — no timestamp we were willing to trust. */
  unknown: Job[];
}

/**
 * Keeps postings inside the window. A posting with no trustworthy timestamp is
 * neither silently dropped nor silently kept: it is returned with
 * `posted_at: null` and `freshness_confidence: "low"` so the caller can decide.
 */
export function filterFreshness(jobs: Job[], freshnessHours: number, now = Date.now()): FreshnessOutcome {
  const cutoff = now - freshnessHours * 3600_000;
  const kept: Job[] = [];
  const droppedStale: Job[] = [];
  const unknown: Job[] = [];

  for (const job of jobs) {
    const stamp = job.posted_at ? Date.parse(job.posted_at) : Number.NaN;

    if (Number.isNaN(stamp)) {
      const flagged: Job = { ...job, posted_at: null, freshness_confidence: "low" };
      unknown.push(flagged);
      kept.push(flagged);
      continue;
    }
    // A timestamp in the future is a broken feed, not a fresh posting.
    if (stamp > now + 3600_000) {
      const flagged: Job = { ...job, posted_at: null, freshness_confidence: "low" };
      unknown.push(flagged);
      kept.push(flagged);
      continue;
    }
    if (stamp >= cutoff) kept.push(job);
    else droppedStale.push(job);
  }

  return { kept, droppedStale, unknown };
}
