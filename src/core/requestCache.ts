import { log } from "../log.js";

/**
 * Two different problems wear the same word "cache", and they carry very
 * different risk:
 *
 * 1. **Coalescing** — the same URL requested again *while the first request is
 *    still in flight*. Sharing that one response is free: nothing can have
 *    changed in the interval, because there is no interval. Measured on a real
 *    call, this alone removes 11 of 18 requests.
 *
 * 2. **Reuse with a TTL** — answering from a response fetched some time ago.
 *    This trades freshness for traffic, and freshness is the entire product, so
 *    it is off unless asked for and deliberately short.
 *
 * Nothing is written to disk and nothing survives the process, so the stateless
 * design is intact: this is a request cache, not a job store.
 */
export interface CacheStats {
  requests: number;
  coalesced: number;
  ttlHits: number;
  fetches: number;
}

interface Entry {
  /** Resolved body, once the request has completed. */
  value?: { status: number; ok: boolean; text: string };
  /** In-flight promise, shared by every later caller. */
  inflight?: Promise<{ status: number; ok: boolean; text: string }>;
  storedAt: number;
}

export class RequestCache {
  private readonly entries = new Map<string, Entry>();
  private readonly stats: CacheStats = { requests: 0, coalesced: 0, ttlHits: 0, fetches: 0 };

  /**
   * @param ttlMs How long a completed response may be reused. 0 disables reuse
   *   entirely, leaving only in-flight coalescing.
   * @param maxEntries Bound on retained responses, so a long sweep cannot grow
   *   memory without limit.
   */
  constructor(
    private readonly ttlMs = 0,
    private readonly maxEntries = 500,
  ) {}

  getStats(): CacheStats {
    return { ...this.stats };
  }

  clear(): void {
    this.entries.clear();
  }

  /**
   * Runs `fetcher` for `key`, sharing an in-flight request and — when a TTL is
   * set — a recent completed one. A failed request is never retained: caching
   * an error would turn one bad moment into minutes of them.
   */
  async run(
    key: string,
    fetcher: () => Promise<{ status: number; ok: boolean; text: string }>,
    now = Date.now(),
  ): Promise<{ status: number; ok: boolean; text: string }> {
    this.stats.requests++;
    const entry = this.entries.get(key);

    if (entry?.inflight) {
      this.stats.coalesced++;
      return entry.inflight;
    }
    if (entry?.value && this.ttlMs > 0 && now - entry.storedAt < this.ttlMs) {
      this.stats.ttlHits++;
      return entry.value;
    }

    this.stats.fetches++;
    const inflight = fetcher()
      .then((value) => {
        // Only a good response is worth keeping; an error must not be pinned.
        if (value.ok && this.ttlMs > 0) {
          this.entries.set(key, { value, storedAt: now });
          this.evict();
        } else {
          this.entries.delete(key);
        }
        return value;
      })
      .catch((error) => {
        this.entries.delete(key);
        throw error;
      });

    this.entries.set(key, { inflight, storedAt: now });
    return inflight;
  }

  /** Oldest-first eviction once the store is over its bound. */
  private evict(): void {
    if (this.entries.size <= this.maxEntries) return;
    const ordered = [...this.entries.entries()].sort((a, b) => a[1].storedAt - b[1].storedAt);
    for (const [key] of ordered.slice(0, this.entries.size - this.maxEntries)) {
      this.entries.delete(key);
    }
    log.debug("request cache evicted", { size: this.entries.size });
  }
}

/**
 * The cache used by board fetches. Coalescing only by default — reuse has to be
 * asked for, because this tool's answer is supposed to be current.
 */
export function cacheTtlFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.BJS_CACHE_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 0;
}
