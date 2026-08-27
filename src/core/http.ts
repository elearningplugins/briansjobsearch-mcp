import { log } from "../log.js";
import { currentDeadline } from "./deadline.js";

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
 * Reads a body under the caller's deadline.
 *
 * httpFetch's forwarding ends when httpFetch returns — it cannot know when the
 * caller has finished with the body — so the response arrives holding a stream
 * that nothing is watching the clock for. That is the half of a request that a
 * slow endpoint actually spends its time in: a 916KB board feed trickling in
 * has passed every check we made before it started.
 *
 * Cancelling the stream is what frees the socket; racing the abort is what
 * makes the deadline prompt, since a cancel is not obliged to settle a read
 * already in flight.
 */
async function readBody(response: Response, signal?: AbortSignal): Promise<string> {
  if (!signal) return response.text();
  if (signal.aborted) {
    await response.body?.cancel().catch(() => {});
    throw signal.reason;
  }
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      void response.body?.cancel().catch(() => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([response.text(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    // Nothing else awaits this race, and an unobserved rejection is a crash.
    aborted.catch(() => {});
  }
}

/** True for the AbortError a deadline produces, however it reached us. */
export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
}

/**
 * Fetch with a timeout and polite backoff. Never throws on a non-2xx status.
 *
 * A deadline reaches the request, its retries and the waits between them. It
 * does not reach a body the caller reads itself: the forwarding has to end when
 * this returns, since nothing here can know when the caller has finished with
 * the response, and leaving a listener per request on a signal that outlives
 * them all is a leak that grows with the run. Callers who need the body under
 * the clock too should use httpText, which reads it here rather than after.
 */
export async function httpFetch(url: string, options: FetchOptions = {}): Promise<Response> {
  // An explicit signal wins; otherwise a request inherits whatever deadline the
  // work around it is running under. See deadline.ts for why the sweep's
  // budget cannot be passed by hand.
  const { timeoutMs = 15_000, retries = 2, signal = currentDeadline(), ...rest } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason;
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1), signal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // The request gets whichever deadline comes first: our own timeout, or the
    // caller's. Forwarded rather than combined, so this needs nothing newer
    // than the AbortController every supported Node already has.
    const onAbort = () => controller.abort(signal!.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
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
      // A deadline is not a flaky network: retrying it burns the time the
      // caller has already said it does not have.
      if (signal?.aborted) throw signal.reason;
      lastError = error;
      log.debug("fetch failed", { url, error: String(error) });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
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
    try {
      // The inner call does not retry: this loop owns that, so a body failure
      // and a request failure cost the same number of attempts.
      const response = await httpFetch(url, { ...rest, signal, retries: 0 });
      const text = response.ok ? await readBody(response, signal) : "";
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
