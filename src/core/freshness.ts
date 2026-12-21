import { isDayOnly } from "./isoDate.js";
import type { Job } from "./types.js";

/** A posting's age in hours, rounded once so every caller agrees; a day with no time counts as at least 24, since it cannot show that a job went up in the past hour. */
export function ageInHours(postedAt: string | null, now: number): number {
  const age = (now - Date.parse(postedAt ?? "")) / 3_600_000;
  if (!Number.isFinite(age)) return Number.NaN;
  return Number((isDayOnly(postedAt) ? Math.max(24, age) : age).toFixed(3));
}

/** Where a posting date falls against a window, by the one rule every tool and the report share: undated, ahead of now beyond the slack, inside, or outside. */
export function placeInWindow(
  postedAt: string | null,
  hours: number,
  now: number,
  futureSlackMs = 3_600_000,
): "undated" | "future" | "inside" | "outside" {
  const stamp = postedAt ? Date.parse(postedAt) : Number.NaN;
  if (Number.isNaN(stamp)) return "undated";
  if (stamp > now + futureSlackMs) return "future";
  return ageInHours(postedAt, now) <= hours ? "inside" : "outside";
}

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
  const kept: Job[] = [];
  const droppedStale: Job[] = [];
  const unknown: Job[] = [];

  for (const job of jobs) {
    const place = placeInWindow(job.posted_at, freshnessHours, now);
    // A timestamp in the future is a broken feed, not a fresh posting.
    if (place === "undated" || place === "future") {
      const flagged: Job = { ...job, posted_at: null, freshness_confidence: "low" };
      unknown.push(flagged);
      kept.push(flagged);
    } else if (place === "inside") kept.push(job);
    else droppedStale.push(job);
  }

  return { kept, droppedStale, unknown };
}
