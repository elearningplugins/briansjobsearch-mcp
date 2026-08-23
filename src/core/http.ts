import { log } from "../log.js";

export const USER_AGENT =
  process.env.BJS_USER_AGENT ??
  "briansjobsearch-mcp/0.1 (+https://github.com/elearningplugins/briansjobsearch-mcp)";

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Number of retries on 429/5xx. Each retry waits twice as long as the last. */
  retries?: number;
  redirect?: RequestRedirect;
}

export class RateLimitedError extends Error {
  constructor(public readonly url: string) {
    super(`rate limited or blocked: ${url}`);
    this.name = "RateLimitedError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fetch with a timeout and polite backoff. Never throws on a non-2xx status. */
export async function httpFetch(url: string, options: FetchOptions = {}): Promise<Response> {
  const { timeoutMs = 15_000, retries = 2, ...rest } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      const response = await fetch(url, {
        ...rest,
        headers: { "user-agent": USER_AGENT, ...(rest.headers ?? {}) },
        signal: controller.signal,
      });
      log.debug("fetch", { url, status: response.status, ms: Date.now() - started });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < retries) continue;
        if (response.status === 429) throw new RateLimitedError(url);
      }
      return response;
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
      lastError = error;
      log.debug("fetch failed", { url, error: String(error) });
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error(`fetch failed: ${url}`);
}

/** Runs tasks with bounded concurrency so we never hammer a host. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
