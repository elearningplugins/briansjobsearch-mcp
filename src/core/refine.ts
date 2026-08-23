import { DEFAULT_SOURCES } from "./sources.js";
import type { FindJobsInput } from "./types.js";

export type RefineDirective = "broaden" | "narrow" | "more_recent";

export interface RefineResult {
  input: FindJobsInput;
  changes: string[];
}

const SENIORITY_LADDER = ["intern", "junior", "mid", "senior", "lead", "staff", "director"];

/**
 * Adjusts a previous find_jobs input. Returns a new input for the caller to
 * re-run — it does not search on its own.
 */
export function refineSearch(previous: FindJobsInput, directive: RefineDirective): RefineResult {
  const next: FindJobsInput = structuredClone(previous);
  const changes: string[] = [];

  if (directive === "broaden") {
    const hours = next.freshness_hours ?? 24;
    if (hours < 168) {
      next.freshness_hours = hours <= 24 ? 72 : 168;
      changes.push(`Widened the window to ${next.freshness_hours} hours.`);
    }
    if (next.sources?.length) {
      next.sources = undefined;
      changes.push("Searched every supported source instead of a subset.");
    }
    if (next.keywords?.length) {
      next.keywords = next.keywords.slice(0, 1);
      changes.push("Kept only the strongest keyword.");
    }
    if (next.seniority) {
      next.seniority = undefined;
      changes.push("Dropped the seniority filter.");
    }
    next.limit = Math.min((next.limit ?? 25) * 2, 50);
    changes.push(`Raised the limit to ${next.limit}.`);
  }

  if (directive === "narrow") {
    const hours = next.freshness_hours ?? 24;
    if (hours > 24) {
      next.freshness_hours = 24;
      changes.push("Tightened the window to 24 hours.");
    }
    if (!next.sources?.length) {
      // The three ATS platforms with authoritative timestamps.
      next.sources = ["greenhouse", "lever", "ashby"].filter((s) => DEFAULT_SOURCES.includes(s));
      changes.push("Limited the search to the ATS platforms with authoritative timestamps.");
    }
    next.limit = Math.max(Math.floor((next.limit ?? 25) / 2), 5);
    changes.push(`Lowered the limit to ${next.limit}.`);
    if (next.seniority) {
      const index = SENIORITY_LADDER.indexOf(next.seniority);
      if (index >= 0) changes.push(`Kept seniority at "${next.seniority}".`);
    }
  }

  if (directive === "more_recent") {
    const hours = next.freshness_hours ?? 24;
    const tightened = hours > 24 ? 24 : hours > 12 ? 12 : hours > 4 ? 4 : 1;
    next.freshness_hours = tightened;
    changes.push(`Tightened the window to ${tightened} hours.`);
  }

  if (!changes.length) changes.push("The search was already at the edge of this directive; nothing changed.");
  return { input: next, changes };
}
