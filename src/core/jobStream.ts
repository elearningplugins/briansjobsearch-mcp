/** One logical posting, published once, whichever leg found it. */
import { authority } from "./dedupe.js";
import { fuzzyKey, normalizeUrl } from "./normalize.js";
import type { Job } from "./types.js";

/** Ties break toward a real timestamp, then a longer snippet — as dedupe does. */
function better(candidate: Job, incumbent: Job): boolean {
  const byAuthority = authority(candidate) - authority(incumbent);
  if (byAuthority !== 0) return byAuthority > 0;
  const confidence = { high: 2, medium: 1, low: 0 } as const;
  const byConfidence = confidence[candidate.freshness_confidence] - confidence[incumbent.freshness_confidence];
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
  /** "merged" when the arrival proved two published slots were one posting. */
  outcome: "added" | "superseded" | "duplicate" | "merged";
  /** Where it sits in `jobs`. Unchanged by a supersede, which is the point. */
  index: number;
}

export class JobStream {
  // A retired slot becomes null rather than being spliced out, because a cursor is an index into this array and removing an element would shift every job behind it into a position some caller has already read past.
  private readonly slots: Array<Job | null> = [];
  private readonly index = new Map<string, number>();
  private supersededCount = 0;
  private duplicateCount = 0;
  private mergedCount = 0;

  /** Every logical posting, best copy of each, in the order first seen. */
  get jobs(): Job[] {
    return this.slots.filter((job): job is Job => job !== null);
  }

  /** Cursor space: positions handed out, retired ones included. */
  get length(): number {
    return this.slots.length;
  }

  /** Jobs at or after a cursor, so a caller is never handed one twice. */
  since(cursor: number): Job[] {
    return this.entriesSince(cursor).map((entry) => entry.job);
  }

  /** The same jobs with the slot each occupies, which is what a cursor counts. */
  entriesSince(cursor: number): Array<{ index: number; job: Job }> {
    const from = Math.max(0, cursor);
    const entries: Array<{ index: number; job: Job }> = [];
    for (let at = from; at < this.slots.length; at++) {
      const job = this.slots[at];
      if (job) entries.push({ index: at, job });
    }
    return entries;
  }

  /** How many slots were retired because a later record proved two were one posting. */
  get merged(): number {
    return this.mergedCount;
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
    // Every matching slot, not the first: a record carrying URL A and identity B proves the slot holding A and the slot holding B were always one posting, and stopping at the first match left both of them published.
    const matched = [
      ...new Set(keys.map((key) => this.index.get(key)).filter((at): at is number => at !== undefined)),
    ].sort((a, b) => a - b);

    if (!matched.length) {
      const at = this.slots.length;
      this.slots.push(job);
      // Both keys point at the slot, so the next arrival matches by whichever road it came in on.
      for (const key of keys) this.index.set(key, at);
      return { outcome: "added", index: at };
    }

    // The earliest slot survives, so a caller who already read it keeps the position it had.
    const surviving = matched[0]!;
    // Starts from what is held and only moves on a strict improvement, so an identical arrival is a duplicate rather than a supersede of itself.
    const heldBefore = this.slots[surviving] ?? job;
    let winner = heldBefore;
    for (const at of matched.slice(1)) {
      const held = this.slots[at];
      if (held && better(held, winner)) winner = held;
    }
    if (better(job, winner)) winner = job;

    for (const at of matched.slice(1)) {
      this.slots[at] = null;
      this.mergedCount++;
    }
    // Every key of every merged slot now points at the survivor, or a later arrival would reopen a slot that has been retired.
    for (const [key, at] of this.index) if (matched.includes(at)) this.index.set(key, surviving);
    for (const key of keys) this.index.set(key, surviving);

    this.slots[surviving] = winner;
    if (matched.length > 1) return { outcome: "merged", index: surviving };
    if (heldBefore !== winner) {
      this.supersededCount++;
      return { outcome: "superseded", index: surviving };
    }
    this.duplicateCount++;
    return { outcome: "duplicate", index: surviving };
  }
}
