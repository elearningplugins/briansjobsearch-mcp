import { log } from "../log.js";
import { currentDeadline } from "./deadline.js";
import { assertPublicRedirectUrl } from "./safeUrl.js";
import { packageVersion } from "../version.js";

export const USER_AGENT =
  process.env.BJS_USER_AGENT ??
  `briansjobsearch-mcp/${packageVersion()} (+https://github.com/elearningplugins/briansjobsearch-mcp)`;

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Number of retries on 429/5xx. Each retry waits twice as long as the last. */
  retries?: number;
  redirect?: RequestRedirect;
  /**
   * A caller's deadline. Aborts the request in flight, and — the part that
   * matters — stops the retries and the backoff waits behind it.
   *
   * Defaults to the ambient deadline (see deadline.ts) when one is in force,
   * so a whole sweep can be bounded without every reader passing this along.
   *
   * A budget that only decides whether to *start* a request still pays for one
   * that has already begun: 15s of timeout plus two backoff waits and two more
   * attempts, long after the caller's deadline passed. That is the difference
   * between bounding what we ask for and bounding what we spend.
   */
  signal?: AbortSignal;
}

export class RateLimitedError extends Error {
  constructor(public readonly url: string) {
    super(`rate limited or blocked: ${url}`);
    this.name = "RateLimitedError";
  }
}

/** A backoff wait that a caller's deadline can cut short. */
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      finish();
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      finish();
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/**
 * Races a body read against the caller's deadline.
 *
 * Cancelling the stream is what frees the socket; racing the abort is what
 * makes the deadline prompt, since a cancel is not obliged to settle a read
 * already in flight.
 */
async function underDeadline<T>(read: () => Promise<T>, response: Response, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    await response.body?.cancel().catch(() => {});
    throw signal.reason;
  }
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      // Rejected before the cancel, not after. Cancelling a stream makes the
      // read in flight fail with a network error, and if that lands first the
      // race reports a deadline as "terminated" — which every caller here
      // reads as a broken endpoint. That is the difference between "we ran out
      // of time" and "this board is unreachable", and the second is remembered
      // for the session.
      reject(signal.reason);
      void response.body?.cancel().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([read(), aborted]);
  } catch (error) {
    // And the same guarantee for a read that failed on its own account once the
    // deadline had passed: past the deadline, the deadline is the reason.
    if (signal.aborted && !isAbortError(error)) throw signal.reason;
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
    // Nothing else awaits this race, and an unobserved rejection is a crash.
    aborted.catch(() => {});
  }
}

/**
 * Puts the response body under the same deadline as the request.
 *
 * The body is where a slow endpoint actually spends its time — a 916KB board
 * feed trickling in has passed every check made before it started — and it is
 * read after httpFetch has returned, so the request's own abort forwarding is
 * long gone by then.
 *
 * Wrapping the two read methods here, rather than asking forty callers to read
 * their bodies differently, is what makes that true everywhere at once,
 * including in a reader written next year that never heard of deadlines. The
 * listener lives only as long as a read is actually in flight, so a signal that
 * outlives a thousand requests never accumulates a thousand listeners.
 */
function guardBody(response: Response, signal?: AbortSignal): Response {
  if (!signal) return response;
  for (const name of ["json", "text"] as const) {
    const original = response[name];
    // A stubbed response in a test may not offer both.
    if (typeof original !== "function") continue;
    const bound = original.bind(response) as () => Promise<unknown>;
    Object.defineProperty(response, name, {
      configurable: true,
      writable: true,
      value: () => underDeadline(bound, response, signal),
    });
  }
  return response;
}

/** True for the AbortError a deadline produces, however it reached us. */
export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
}

/**
 * Fetch with a timeout and polite backoff. Never throws on a non-2xx status.
 *
 * A deadline reaches the request, its retries, the waits between them, and the
 * body — `json()` and `text()` on the response come back under the same clock,
 * so a caller that reads its own body needs to do nothing to be bounded.
 */
/**
 * How long a host that has just said 429 is left alone.
 *
 * `pacer.ts` does this for search engines, carefully, and nothing did it for
 * ATS board reads — they went out through mapLimit with no per-host interval at
 * all. A full-platform sweep is exactly where that matters: reading Workable's
 * 4,766 boards tripped its limit and came back 12.5% reachable, against 94-100%
 * for platforms that tolerate the same pace. Reporting that honestly was the
 * first half of the fix (FINDING 19); not causing it is this half.
 *
 * Per host, because a throttle is per host: being slowed by Workable is no
 * reason to slow down against Greenhouse.
 */
// Read per call, not at import: a suite that stubs 429s must be able to turn
// this off, and reading it once at load meant every such test paid the wait.
const cooloffBaseMs = () => Number(process.env.BJS_HOST_COOLOFF_MS ?? 1_500);
const cooloffMaxMs = () => Number(process.env.BJS_HOST_COOLOFF_MAX_MS ?? 60_000);
const hostCooloff = new Map<string, { until: number; strikes: number }>();

/** Test seam, and a way for a long-lived process to forget an old sulk. */
export function resetHostCooloff(): void {
  hostCooloff.clear();
}

export function hostCooloffState(host: string): { until: number; strikes: number } | undefined {
  return hostCooloff.get(host);
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return url; }
}

/** Each consecutive 429 doubles the wait; the first success clears it. */
export function noteHostThrottled(url: string, now = Date.now()): void {
  const host = hostOf(url);
  const strikes = (hostCooloff.get(host)?.strikes ?? 0) + 1;
  const base = cooloffBaseMs();
  if (base <= 0) { hostCooloff.set(host, { until: 0, strikes }); return; }
  const wait = Math.min(base * 2 ** (strikes - 1), cooloffMaxMs());
  hostCooloff.set(host, { until: now + wait, strikes });
}

export function noteHostOk(url: string): void {
  hostCooloff.delete(hostOf(url));
}

async function waitForHost(url: string, signal?: AbortSignal): Promise<void> {
  const state = hostCooloff.get(hostOf(url));
  if (!state) return;
  const remaining = state.until - Date.now();
  if (remaining > 0) await sleep(remaining, signal);
}

export async function httpFetch(url: string, options: FetchOptions = {}): Promise<Response> {
  // An explicit signal wins; otherwise a request inherits whatever deadline the
  // work around it is running under. See deadline.ts for why the sweep's
  // budget cannot be passed by hand.
  const { timeoutMs = 15_000, retries = 2, signal = currentDeadline(), redirect = "manual", ...rest } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason;
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1), signal);
    await waitForHost(url, signal);
    let nextUrl = url;
    let hops = 0;
    try {
      while (hops < 8) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const onAbort = () => controller.abort(signal!.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        const started = Date.now();
        try {
          const response = await fetch(nextUrl, {
            ...rest,
            redirect,
            headers: { "user-agent": USER_AGENT, ...(rest.headers ?? {}) },
            signal: controller.signal,
          });
          log.debug("fetch", { url: nextUrl, status: response.status, ms: Date.now() - started });
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            if (!location) return guardBody(response, signal);
            const target = new URL(location, nextUrl).toString();
            await assertPublicRedirectUrl(target);
            nextUrl = target;
            hops++;
            continue;
          }
          guardBody(response, signal);
          if (response.status === 429) noteHostThrottled(nextUrl);
          else if (response.ok) noteHostOk(nextUrl);
          if (response.status === 429 || response.status >= 500) {
            if (attempt < retries) break;
            if (response.status === 429) throw new RateLimitedError(nextUrl);
          }
          return response;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        }
      }
      throw new Error(`too many redirects: ${url}`);
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
      if (signal?.aborted) throw signal.reason;
      lastError = error;
      log.debug("fetch failed", { url: nextUrl, error: String(error) });
      if (attempt >= retries) break;
    }
  }
  throw lastError ?? new Error(`fetch failed: ${url}`);
}

/**
 * Fetches a URL and reads its body, retrying the pair together.
 *
 * `httpFetch` retries the *request*, but the body is read by the caller
 * afterwards, so a connection dropped mid-body throws outside every retry it
 * has. That is not a corner case: it is where the failure actually lands on a
 * large response. JobDiva's board feed is 916KB and failed roughly one read in
 * six this way, each time reported as a board that "could not be read" — a
 * readable board turned into a silent gap, which is the failure this whole
 * tool exists to avoid.
 *
 * Returns the status rather than throwing on a non-2xx, matching `httpFetch`.
 */
export async function httpText(
  url: string,
  options: FetchOptions = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  const { retries = 2, signal = currentDeadline(), ...rest } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason;
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1), signal);
    // A host that just asked us to slow down is given that time before the
    // next request to it, whichever caller makes it.
    await waitForHost(url, signal);
    try {
      // The inner call does not retry: this loop owns that, so a body failure
      // and a request failure cost the same number of attempts.
      const response = await httpFetch(url, { ...rest, signal, retries: 0 });
      // Already under the deadline: httpFetch guarded the body on the way out.
      const text = response.ok ? await response.text() : "";
      return { ok: response.ok, status: response.status, text };
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
      if (signal?.aborted) throw signal.reason;
      lastError = error;
      log.debug("fetch body failed", { url, attempt, error: String(error) });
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
