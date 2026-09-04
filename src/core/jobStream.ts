/** One logical posting, published once, whichever leg found it. */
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

/** The keys under which a job is the same logical posting. */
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

  /** Offer a job to the stream. */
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
      // Both keys point at the slot, so the next arrival matches by whichever road it came in on.
      for (const key of keys) this.index.set(key, at);
      return { outcome: "added", index: at };
    }

    // A posting can gain a key it lacked, and that key must point at the slot it already occupies.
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
