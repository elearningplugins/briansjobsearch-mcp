import { isDayOnly } from "./isoDate.js";
import type { Job } from "./types.js";

/** A posting's age in hours, rounded once so every caller agrees; a day with no time counts as at least 24, since it cannot show that a job went up in the past hour. */
export function ageInHours(postedAt: string | null, now: number): number {
  const age = (now - postedMoment(postedAt)) / 3_600_000;
  if (!Number.isFinite(age)) return Number.NaN;
  return Number((isDayOnly(postedAt) ? Math.max(24, age) : age).toFixed(3));
}

/** When a posting went up, for measuring its age; a bare day starts at whichever midnight is later, UTC's or this computer's, since a day counted on either calendar ("Posted Today" on a US evening) is still today on it. */
export function postedMoment(postedAt: string | null): number {
  const stamp = Date.parse(postedAt ?? "");
  const local = localMidnight(postedAt);
  return local === null || !Number.isFinite(stamp) ? stamp : Math.max(stamp, local);
}

/** The start of a bare day on this computer's calendar; null for anything but a bare day. */
export function localMidnight(postedAt: string | null): number | null {
  if (!isDayOnly(postedAt)) return null;
  const [year, month, day] = postedAt!.trim().split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day).getTime();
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
  // A bare day has begun once it has begun on either calendar, so a day already here in Tokyo is not in the future.
  if (Math.min(stamp, localMidnight(postedAt) ?? stamp) > now + futureSlackMs) return "future";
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
