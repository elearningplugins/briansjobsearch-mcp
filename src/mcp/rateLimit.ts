const buckets = new Map<string, { tokens: number; updated: number }>();

interface Limit {
  /** Tokens added per millisecond. */
  rate: number;
  /** Maximum burst size. */
  burst: number;
}

const LIMITS: Record<string, Limit> = {
  find_jobs: { rate: 1 / 60_000, burst: 1 },
  expand_boards: { rate: 1 / 30_000, burst: 2 },
  verify_jobs: { rate: 1 / 10_000, burst: 5 },
  deep_sweep: { rate: 1 / 300_000, burst: 1 },
  vendor_search: { rate: 1 / 30_000, burst: 2 },
  scan_site: { rate: 1 / 15_000, burst: 3 },
  expand_career_page: { rate: 1 / 15_000, burst: 3 },
  discover_wellfound: { rate: 1 / 60_000, burst: 1 },
  discover_hacker_news: { rate: 1 / 60_000, burst: 1 },
  discover_bluesky: { rate: 1 / 60_000, burst: 1 },
};

export class RateLimitError extends Error {
  constructor(tool: string) {
    super(`Rate limit exceeded for ${tool}. Wait a moment and retry.`);
    this.name = "RateLimitError";
  }
}

/** Test seam for token refill behaviour. */
let nowMs: () => number = () => Date.now();

export function setNowForTests(fn: (() => number) | null): void {
  nowMs = fn ?? (() => Date.now());
}

/** Test seam. */
export function resetRateLimits(): void {
  buckets.clear();
}

/** Throws when the per-tool token bucket is empty. */
export function checkRateLimit(tool: string, cost = 1): void {
  const limit = LIMITS[tool];
  if (!limit) return;
  const now = nowMs();
  const state = buckets.get(tool) ?? { tokens: limit.burst, updated: now };
  const elapsed = Math.max(0, now - state.updated);
  state.tokens = Math.min(limit.burst, state.tokens + elapsed * limit.rate);
  state.updated = now;
  if (state.tokens < cost) {
    buckets.set(tool, state);
    throw new RateLimitError(tool);
  }
  state.tokens -= cost;
  buckets.set(tool, state);
}
