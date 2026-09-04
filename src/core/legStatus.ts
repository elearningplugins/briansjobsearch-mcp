/**
 * What each leg of a run is doing, while it is doing it.
 *
 * A complete catalog crawl is one to two hours. The sweep store could already
 * hand back jobs incrementally, but everything it said about progress was the
 * catalog's: boards read out of a slice total. The other legs — the
 * cross-company indexes, the Wellfound browse pages, the background board
 * refresh — were invisible. A run whose index leg had failed and whose catalog
 * was three minutes from its first match looked exactly like a run that was
 * working, for three minutes.
 *
 * So each leg reports its own lifecycle. The states are deliberately plain:
 *
 *   pending    registered, not started
 *   running    started, not finished
 *   complete   finished, having read everything it was going to read
 *   capped     finished early against a documented bound — a budget, a page
 *              cap, a rate limit. Not a failure, and emphatically not the same
 *              as complete: the difference is whether coverage is whole
 *   failed     did not finish. The run continues; this leg contributed nothing
 *   skipped    not selected for this run, and why
 *
 * "Complete" for a run means every enabled leg reached one of the terminal
 * states, not that everything findable was found. A run of five capped legs is
 * complete and bounded, and says so.
 */
export type LegState = "pending" | "running" | "complete" | "capped" | "failed" | "skipped";

export interface LegStatus {
  /** Route id from the registry, so a leg here names a route there. */
  leg: string;
  label: string;
  state: LegState;
  /** Why it is skipped, capped or failed. Absent while it is going well. */
  detail?: string;
  /** Network requests this leg has spent, when it can count them. */
  requests?: number;
  /** Things it looked at: boards, pages, postings — the leg says which in `unit`. */
  candidates?: number;
  /** What `candidates` counts, so a number is never ambiguous. */
  unit?: string;
  /** Jobs this leg contributed, before cross-leg dedupe. */
  jobs?: number;
  /** True when a host rate-limited this leg, so partial is not empty. */
  rate_limited?: boolean;
  started_at?: number;
  finished_at?: number;
  elapsed_ms?: number;
}

/** A leg reporting on itself. Every field is optional but the state. */
export type LegUpdate = Partial<Omit<LegStatus, "leg" | "label">> & { state?: LegState };

/** The terminal states. A run is complete when every enabled leg is in one. */
export const TERMINAL_STATES: LegState[] = ["complete", "capped", "failed", "skipped"];

export function isTerminal(state: LegState): boolean {
  return TERMINAL_STATES.includes(state);
}

/**
 * The legs of one run, in registry order.
 *
 * Ordered rather than a bare map because a caller renders this as a status
 * list, and a list whose rows reorder as they finish is unreadable.
 */
export class LegTracker {
  private readonly legs = new Map<string, LegStatus>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Declare a leg before it runs, so a run that never starts one still shows it. */
  register(leg: string, label: string, state: LegState = "pending", detail?: string): void {
    if (this.legs.has(leg)) return;
    this.legs.set(leg, { leg, label, state, ...(detail ? { detail } : {}) });
  }

  update(leg: string, update: LegUpdate): void {
    const existing = this.legs.get(leg);
    if (!existing) return;
    const next: LegStatus = { ...existing, ...update };
    if (update.state === "running" && existing.state !== "running") next.started_at = this.now();
    if (update.state && isTerminal(update.state)) {
      next.finished_at = this.now();
      next.elapsed_ms = next.started_at ? next.finished_at - next.started_at : 0;
    }
    this.legs.set(leg, next);
  }

  /** Every leg, in the order it was registered. */
  list(): LegStatus[] {
    return [...this.legs.values()];
  }

  /** True when every leg that was not skipped has reached a terminal state. */
  get settled(): boolean {
    return this.list().every((leg) => isTerminal(leg.state));
  }

  /** Legs that failed, so a run can say what it lost without failing itself. */
  get failed(): LegStatus[] {
    return this.list().filter((leg) => leg.state === "failed");
  }

  /** Legs that stopped against a bound, so "complete" is never read as "exhaustive". */
  get capped(): LegStatus[] {
    return this.list().filter((leg) => leg.state === "capped");
  }
}
