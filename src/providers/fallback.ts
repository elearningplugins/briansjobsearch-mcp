import { RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

/**
 * Tries each provider in order until one returns hits. Key-free search engines
 * challenge automated traffic unpredictably, so a single blocked engine must
 * not zero out a run — but a provider that is merely empty for one query is
 * still worth falling through, since a block and an empty page look alike.
 */
export class FallbackProvider implements SearchProvider {
  readonly name: string;
  readonly concurrency: number;
  readonly minIntervalMs: number;
  /** Engines that have thrown a block this session; skipped on later queries. */
  private readonly blocked = new Set<string>();

  constructor(private readonly providers: SearchProvider[]) {
    if (!providers.length) throw new Error("FallbackProvider needs at least one provider");
    this.name = providers.map((p) => p.name).join("+");
    // The chain is only as polite as its most fragile member.
    this.concurrency = Math.min(...providers.map((p) => p.concurrency ?? 4));
    this.minIntervalMs = Math.max(...providers.map((p) => p.minIntervalMs ?? 0));
  }

  drainNotices(): string[] {
    return this.providers.flatMap((provider) => provider.drainNotices?.() ?? []);
  }

  close(): void {
    for (const provider of this.providers) provider.close?.();
  }

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    let lastError: unknown;
    // One provider answering, even with nothing, makes this an answer; every one of them failing is an outage and is thrown as one.
    let answered = false;
    const usable = this.providers.filter((p) => !this.blocked.has(p.name));
    // If everything is blocked, retry the whole chain rather than give up.
    for (const provider of usable.length ? usable : this.providers) {
      try {
        const hits = await provider.search(query);
        answered = true;
        if (hits.length) return hits;
      } catch (error) {
        lastError = error;
        if (error instanceof RateLimitedError) {
          this.blocked.add(provider.name);
          log.warn("provider blocked, falling through", { provider: provider.name });
        } else {
          log.debug("provider errored", { provider: provider.name, error: String(error) });
        }
      }
    }
    if (lastError instanceof RateLimitedError) throw lastError;
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- rethrows whatever the last provider threw, Error or not
    if (!answered && lastError !== undefined) throw lastError;
    return [];
  }
}
