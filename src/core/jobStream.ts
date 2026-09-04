/**
 * One logical posting, published once, whichever leg found it.
 *
 * A comprehensive run has several legs reaching the same job by different
 * roads: web search finds a Greenhouse posting, the catalog leg reads the whole
 * board it sits on, the SmartRecruiters index answers for the company, and the
 * Wellfound browse page lists it again under a different URL. The finished
 * pipeline has always known how to resolve that — `dedupe()` keeps the copy
 * with the most authority — but a *streaming* run could not use it, because
 * dedupe takes a finished array and a sweep publishes jobs as it finds them.
 *
 * So the sweep store deduplicated on `job.id || job.apply_url`, an exact match,
 * and the same opening reached by two roads was published twice.
 *
 * This applies the same authority rules incrementally. Two rules govern it:
 *
 *   - a logical posting is published exactly once, so a caller polling with a
 *     cursor never receives it twice;
 *   - when a better copy arrives later — first-party over aggregator, an
 *     authoritative timestamp over a guess — it replaces the earlier one in
 *     place rather than being appended.
 *
 * Replacing in place has one honest consequence, and it is the right trade: a
 * caller who already read the earlier copy keeps it, because republishing it
 * would break the first rule. `superseded` counts how often that happened, so
 * the run can say so rather than the caller having to wonder.
 */
import { authority } from "./dedupe.js";
import { fuzzyKey, normalizeUrl } from "./normalize.js";
import type { Job } from "./types.js";

/** Ties break toward a real timestamp, then a longer snippet — as dedupe does. */
function better(candidate: Job, incumbent: Job): boolean {
  const byAuthority = authority(candidate) - authority(incumbent);
  if (byAuthority !== 0) return byAuthority > 0;
  const confidence = { high: 2, medium: 1, low: 0 } as const;
  const byConfidence =
    confidence[candidate.freshness_confidence] - confidence[incumbent.freshness_confidence];
  if (byConfidence !== 0) return byConfidence > 0;
  return candidate.snippet.length > incumbent.snippet.length;
}

/**
 * The keys under which a job is the same logical posting.
 *
 * Both, not one: the URL key collapses the same page reached twice, and the
 * fuzzy key collapses the same opening published at two URLs — an ATS posting
 * and the company's own careers-page mirror of it. Location stays in the fuzzy
 * key for the reason dedupe keeps it there: the same title in London, Toronto
 * and New York is three real jobs.
 */
export function jobKeys(job: Job): string[] {
  const keys = [`url:${normalizeUrl(job.apply_url)}`];
  if (job.company && job.title) keys.push(`job:${fuzzyKey(job.company, job.title, job.location)}`);
  return keys;
}

export interface AddResult {
  /** "added" when the job is new, "superseded" when it replaced a worse copy. */
  outcome: "added" | "superseded" | "duplicate";
  /** Where it sits in `jobs`. Unchanged by a supersede, which is the point. */
  index: number;
}

export class JobStream {
  private readonly slots: Job[] = [];
  private readonly index = new Map<string, number>();
  private supersededCount = 0;
  private duplicateCount = 0;

  /** Every logical posting, best copy of each, in the order first seen. */
  get jobs(): Job[] {
    return this.slots;
  }

  /** How many times a better copy of an already-published posting arrived. */
  get superseded(): number {
    return this.supersededCount;
  }

  /** How many arrivals were the same posting, no better than what was held. */
  get duplicates(): number {
    return this.duplicateCount;
  }

  /**
   * Offer a job to the stream.
   *
   * Returns "added" only for a posting nobody has seen, which is the one case a
   * caller should publish.
   */
  add(job: Job): AddResult {
    const keys = jobKeys(job);
    let slot: number | undefined;
    for (const key of keys) {
      const found = this.index.get(key);
      if (found !== undefined) {
        slot = found;
        break;
      }
    }

    if (slot === undefined) {
      const at = this.slots.length;
      this.slots.push(job);
      // Both keys point at the slot, so the next arrival matches by whichever
      // road it came in on.
      for (const key of keys) this.index.set(key, at);
      return { outcome: "added", index: at };
    }

    // A posting can gain a key it did not have — the first copy may have had no
    // company name, so no fuzzy key — and the new key must point at the same
    // slot or the third arrival opens a second one.
    for (const key of keys) if (!this.index.has(key)) this.index.set(key, slot);

    if (better(job, this.slots[slot]!)) {
      this.slots[slot] = job;
      this.supersededCount++;
      return { outcome: "superseded", index: slot };
    }
    this.duplicateCount++;
    return { outcome: "duplicate", index: slot };
  }
}
