import { setTimeout as delay } from "node:timers/promises";
import { log } from "../log.js";
import { currentDeadline } from "./deadline.js";

export interface PacerOptions {
  /** Base gap between queries, before jitter. */
  intervalMs: number;
  /** Fraction of the interval to randomise by, so the rhythm is not metronomic. */
  jitter?: number;
  /** How long to stand down after a challenge. */
  cooloffMs?: number;
  /** Each challenge multiplies the interval by this, up to maxIntervalMs. */
  backoffFactor?: number;
  maxIntervalMs?: number;
  /** Give up entirely after this many challenges. */
  maxChallenges?: number;
}

/**
 * Paces a sweep so it looks like a person searching rather than a script.
 *
 * A 40-source sweep is several hundred queries. Fired back to back they read as
 * exactly what they are and the engine starts serving challenges within a few
 * dozen — after which nothing works for hours. Spacing them out, jittering the
 * gap, and standing well back after a challenge is both politer and, in
 * wall-clock terms, faster than getting blocked and retrying later.
 */
export class Pacer {
  private intervalMs: number;
  private readonly jitter: number;
  private readonly cooloffMs: number;
  private readonly backoffFactor: number;
  private readonly maxIntervalMs: number;
  private readonly maxChallenges: number;

  private nextSlot = 0;
  private challenges = 0;

  constructor(options: PacerOptions) {
    this.intervalMs = Math.max(0, options.intervalMs);
    this.jitter = options.jitter ?? 0.4;
    this.cooloffMs = options.cooloffMs ?? 5 * 60_000;
    this.backoffFactor = options.backoffFactor ?? 2;
    this.maxIntervalMs = options.maxIntervalMs ?? 120_000;
    this.maxChallenges = options.maxChallenges ?? 5;
  }

  /** True once we have been challenged so often that continuing is pointless. */
  get exhausted(): boolean {
    return this.challenges >= this.maxChallenges;
  }

  get challengeCount(): number {
    return this.challenges;
  }

  get currentIntervalMs(): number {
    return this.intervalMs;
  }

  /**
   * Waits until this query's turn. Safe to call from concurrent workers.
   *
   * A pending cooloff is honoured even when the interval is zero — otherwise
   * standing down after a challenge would be silently skipped by an unpaced
   * provider, which is exactly when it matters most.
   */
  async wait(signal: AbortSignal | undefined = currentDeadline()): Promise<void> {
    const now = Date.now();
    const readyAt = Math.max(now, this.nextSlot);
    const jittered = this.intervalMs > 0 ? this.intervalMs * (1 + (Math.random() * 2 - 1) * this.jitter) : 0;
    this.nextSlot = readyAt + Math.max(0, jittered);
    const ms = readyAt - now;
    // Abortable, because a cooloff is five minutes and the caller's deadline or cancellation must be able to end it.
    const signals = [signal, this.cancelled.signal].filter((s): s is AbortSignal => s !== undefined);
    if (ms > 0) await delay(ms, undefined, { signal: AbortSignal.any(signals) });
  }

  private readonly cancelled = new AbortController();

  /** Ends every pending and future wait at once, for a run that has decided to stop. */
  cancel(): void {
    this.cancelled.abort(new Error("pacing cancelled"));
  }

  /**
   * Records a challenge: back off, then stand down before anything else runs.
   * Returns false once the sweep should be abandoned.
   */
  async challenged(): Promise<boolean> {
    this.challenges++;
    this.intervalMs = Math.min(this.intervalMs * this.backoffFactor, this.maxIntervalMs);

    if (this.exhausted) {
      log.warn("too many challenges; abandoning the sweep", { challenges: this.challenges });
      return false;
    }

    // Push every worker's next slot past the cooloff, not just this one.
    this.nextSlot = Math.max(this.nextSlot, Date.now() + this.cooloffMs);
    log.warn("challenged; standing down before continuing", {
      challenges: this.challenges,
      cooloff_s: Math.round(this.cooloffMs / 1000),
      new_interval_s: Math.round(this.intervalMs / 1000),
    });
    return true;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reads pacing from the environment, falling back to the provider's own hint. */
export function pacerFor(providerIntervalMs: number | undefined, env: NodeJS.ProcessEnv = process.env): Pacer {
  const configured = Number(env.BJS_SEARCH_INTERVAL_MS);
  const intervalMs = Number.isFinite(configured) && configured >= 0 ? configured : (providerIntervalMs ?? 0);

  const cooloff = Number(env.BJS_COOLOFF_MS);
  const maxChallenges = Number(env.BJS_MAX_CHALLENGES);

  return new Pacer({
    intervalMs,
    cooloffMs: Number.isFinite(cooloff) && cooloff >= 0 ? cooloff : undefined,
    maxChallenges: Number.isFinite(maxChallenges) && maxChallenges > 0 ? maxChallenges : undefined,
  });
}
