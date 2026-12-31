/** One logical posting, published once, whichever leg found it. */
import { authority, sameRequisition, withAlternates } from "./dedupe.js";
import { compareIdentity, fuzzyKeyOrNull, normalizeUrl, postingIdentity } from "./normalize.js";
import type { Job } from "./types.js";

/** True when two records are provably one posting: the same link, or ids from one issuer that agree. */
function provenSame(held: Job, job: Job): boolean {
  if (normalizeUrl(held.apply_url) === normalizeUrl(job.apply_url)) return true;
  return compareIdentity(held.apply_url, job.apply_url)?.same === true;
}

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
  const identity = fuzzyKeyOrNull(job.company, job.title, job.location);
  if (identity) keys.push(`job:${identity}`);
  // The id a known platform issued, so a second link to one requisition finds it even when its label points at another; digits guessed from a generic URL ("software-intern-2027") are never a key.
  const stated = postingIdentity(job.apply_url);
  if (stated?.provider) keys.push(`id:${stated.namespace}:${stated.id}`);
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
  /** The keys pointing at each slot, so a merge repoints only the merged slots' keys rather than walking the whole index. */
  private readonly slotKeys = new Map<number, Set<string>>();
  private supersededCount = 0;
  private duplicateCount = 0;
  private mergedCount = 0;
  /** Bumped on every change to a slot already handed out, so a client holding an older value knows what to re-read. */
  private revisionSeq = 0;
  /** The revision at which each changed slot last changed. */
  private readonly changedAt = new Map<number, number>();
  /** The revision at which each retired slot was retired. */
  private readonly retiredAt = new Map<number, number>();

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

  /** Points a key at a slot, keeping the reverse map in step. */
  private point(key: string, at: number): void {
    const before = this.index.get(key);
    if (before === at) return;
    if (before !== undefined) this.slotKeys.get(before)?.delete(key);
    this.index.set(key, at);
    const keys = this.slotKeys.get(at) ?? new Set<string>();
    keys.add(key);
    this.slotKeys.set(at, keys);
  }

  /** The current revision; pass it back as since_revision to receive only later changes. */
  get revision(): number {
    return this.revisionSeq;
  }

  /** Changes to slots below `cursor` made after `sinceRevision`: the jobs whose content changed, and the slots retired by a merge. */
  revisionsSince(
    cursor: number,
    sinceRevision: number,
  ): { revised: Array<{ index: number; job: Job; at: number }>; retired: number[]; retiredAt: number[] } {
    const revised: Array<{ index: number; job: Job; at: number }> = [];
    for (const [index, at] of this.changedAt) {
      const held = this.slots[index];
      if (index < cursor && at > sinceRevision && held) revised.push({ index, job: held, at });
    }
    const retiredPairs = [...this.retiredAt]
      .filter(([index, at]) => index < cursor && at > sinceRevision)
      .sort((a, b) => a[0] - b[0]);
    return {
      revised: revised.sort((a, b) => a.index - b.index),
      retired: retiredPairs.map(([index]) => index),
      // The revision at which each retired slot went, so a page too large to carry every change can stop at one.
      retiredAt: retiredPairs.map(([, at]) => at),
    };
  }

  /** How many jobs entriesSince would return, counted without building them. */
  countSince(cursor: number): number {
    let count = 0;
    for (let at = Math.max(0, cursor); at < this.slots.length; at++) if (this.slots[at]) count++;
    return count;
  }

  /** How many changes revisionsSince would return, counted without building them. */
  countChangesSince(cursor: number, sinceRevision: number): number {
    let count = 0;
    for (const [index, at] of this.changedAt) if (index < cursor && at > sinceRevision && this.slots[index]) count++;
    for (const [index, at] of this.retiredAt) if (index < cursor && at > sinceRevision) count++;
    return count;
  }

  /** Live jobs, and how many of them carry no posting date, without copying the list. */
  counts(): { found: number; undated: number } {
    let found = 0;
    let undated = 0;
    for (const job of this.slots) {
      if (!job) continue;
      found++;
      if (!job.posted_at) undated++;
    }
    return { found, undated };
  }

  /** Slots changed since they were first published, retired ones included. */
  get revisedCount(): number {
    return this.changedAt.size + this.retiredAt.size;
  }

  /** Records that a published job changed in place, such as pay found by a later pass; returns its slot when that changed what the stream holds. */
  revise(job: Job): number | undefined {
    const at = jobKeys(job)
      .map((key) => this.index.get(key))
      .find((slot) => slot !== undefined);
    const held = at === undefined ? null : this.slots[at];
    if (at === undefined || !held) return undefined;
    // Pay belongs to one requisition, so it moves only onto the same link or a link stating the same id; a label match proves neither.
    if (!sameRequisition(held, job) || !provenSame(held, job)) return undefined;
    // The stream may hold a better copy from another leg, so only pay and a missing employer name are carried across, never over what is already stated.
    const patch: Partial<Job> = {};
    if (!held.salary && job.salary) patch.salary = job.salary;
    if (!held.company && job.company) patch.company = job.company;
    const next = held === job ? job : Object.keys(patch).length ? { ...held, ...patch } : held;
    if (next === held && held !== job) return undefined;
    this.slots[at] = next;
    this.changedAt.set(at, ++this.revisionSeq);
    return at;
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
    // A slot reached only through the label but holding a different requisition on the employer's ATS is a separate job, not a duplicate.
    const matched = [
      ...new Set(
        keys
          .map((key) => this.index.get(key))
          .filter((at): at is number => at !== undefined)
          .filter((at) => {
            const held = this.slots[at];
            return !held || sameRequisition(held, job);
          }),
      ),
    ].sort((a, b) => a - b);

    if (!matched.length) {
      const at = this.slots.length;
      this.slots.push(job);
      // Both keys point at the slot, so the next arrival matches by whichever road it came in on; a label already held by a separate requisition keeps pointing there.
      for (const key of keys) if (!this.index.has(key)) this.point(key, at);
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
    // A second first-party link under the same label may be a separate requisition, so it rides along on the survivor rather than vanishing.
    const group = [
      heldBefore,
      job,
      ...matched
        .slice(1)
        .map((at) => this.slots[at])
        .filter((held): held is Job => held !== null),
    ];
    const best = winner;
    winner = withAlternates(best, group);

    const changed = matched.length > 1 || heldBefore !== winner;
    if (changed) this.revisionSeq++;
    for (const at of matched.slice(1)) {
      this.slots[at] = null;
      this.mergedCount++;
      this.changedAt.delete(at);
      this.retiredAt.set(at, this.revisionSeq);
    }
    // Every key of every merged slot now points at the survivor, or a later arrival would reopen a slot that has been retired; a plain duplicate retires nothing and moves no key.
    for (const at of matched.slice(1)) {
      for (const key of [...(this.slotKeys.get(at) ?? [])]) this.point(key, surviving);
      this.slotKeys.delete(at);
    }
    for (const key of keys) this.point(key, surviving);

    this.slots[surviving] = winner;
    if (changed) this.changedAt.set(surviving, this.revisionSeq);
    if (matched.length > 1) return { outcome: "merged", index: surviving };
    if (heldBefore !== best) {
      this.supersededCount++;
      return { outcome: "superseded", index: surviving };
    }
    this.duplicateCount++;
    return { outcome: "duplicate", index: surviving };
  }
}
