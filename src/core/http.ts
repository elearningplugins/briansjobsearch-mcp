import { AsyncLocalStorage } from "node:async_hooks";
import { shutdownSignal } from "./shutdown.js";
import { log } from "../log.js";
import { effectiveSignal } from "./deadline.js";
import { assertPublicRedirectUrl, publicOnlyDispatcher } from "./safeUrl.js";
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
  /** Every socket must reach a public address; on by default, and only a caller's own local integration passes false. */
  publicOnly?: boolean;
}

/** The host refused to serve the page at all, which says nothing about whether the posting is open. */
export class BlockedError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
  ) {
    super(`blocked ${status}: ${url}`);
    this.name = "BlockedError";
  }
}

/** A redirect was not followed because following it would leak credentials or downgrade to plain HTTP. */
export class RedirectRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedirectRefusedError";
  }
}

/** Headers that carry nothing secret; a request sending any other header is treated as credentialed. */
const PLAIN_HEADERS = new Set(["accept", "accept-language", "accept-encoding", "content-type", "user-agent"]);

/** True when a request carries a header outside PLAIN_HEADERS, such as an API key, cookie or CSRF token. */
function carriesCredentials(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((name) => !PLAIN_HEADERS.has(name.toLowerCase()));
}

/** The request to send after a redirect: 303, and 301/302 after a POST, become a GET with no body, as the Fetch standard says. */
function redirectedRequest(
  status: number,
  request: { method: string; body?: string; headers: Record<string, string> },
): { method: string; body?: string; headers: Record<string, string> } {
  const method = request.method.toUpperCase();
  const toGet =
    (status === 303 && method !== "GET" && method !== "HEAD") ||
    ((status === 301 || status === 302) && method === "POST");
  if (!toGet) return request;
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !/^content-/i.test(name)));
  return { method: "GET", headers };
}

/** Refuses a redirect that downgrades HTTPS to HTTP, or that carries credentials to another origin. */
function assertRedirectAllowed(from: URL, to: URL, headers: Record<string, string>): void {
  if (from.protocol === "https:" && to.protocol !== "https:") {
    throw new RedirectRefusedError(`refused redirect downgrade from ${from.origin} to ${to.origin}`);
  }
  if (from.origin !== to.origin && carriesCredentials(headers)) {
    throw new RedirectRefusedError(
      `refused cross-origin redirect with credentials from ${from.origin} to ${to.origin}`,
    );
  }
}

export class RateLimitedError extends Error {
  constructor(public readonly url: string) {
    super(`rate limited or blocked: ${url}`);
    this.name = "RateLimitedError";
  }
}

/**
 * The server failed, after every retry. Nothing was learned about the resource.
 *
 * A 500 and a 404 are not the same finding, but they reach a caller the same
 * way — as a response that is not `ok` — so every board fetcher collapses both
 * to `null`, and `expandBoards` reports the pair as "the token may be wrong, or
 * the board may not be public". That sentence is a guess about the employer
 * made from a fact about their server, and it is wrong exactly when the board
 * is fine.
 *
 * It costs recall as well as accuracy: a board recorded unreachable is skipped
 * for five minutes, so one burst of 5xx blanks a working board for the rest of
 * a sweep that will never come back to it. The 429 path already draws this
 * distinction, for precisely this reason; a 5xx has the same claim to it.
 *
 * Thrown only once the retries are spent. Callers already handle a throw from
 * here — an exhausted network failure has always propagated this way — so this
 * names an error that was previously silent rather than introducing a new one.
 */
export class TransientError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
  ) {
    super(`server error ${status}: ${url}`);
    this.name = "TransientError";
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
/** The cleanup a handed-off response owes once its body is done with, for readers that stream it rather than calling text() or json(). */
const settlers = new WeakMap<Response, () => void>();

/** Ends a response's per-request timer and abort forwarding; for a caller that read the body through its own stream reader. */
function settle(response: Response): void {
  settlers.get(response)?.();
  settlers.delete(response);
}

function guardBody(response: Response, signal?: AbortSignal, onSettled?: () => void): Response {
  if (!signal) return response;
  for (const name of ["json", "text"] as const) {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- rebound to the response on the next line
    const original = response[name];
    // A stubbed response in a test may not offer both.
    if (typeof original !== "function") continue;
    const bound = original.bind(response) as () => Promise<unknown>;
    Object.defineProperty(response, name, {
      configurable: true,
      writable: true,
      value: () => underDeadline(bound, response, signal).finally(() => onSettled?.()),
    });
  }
  return response;
}

/** True for the AbortError a deadline produces, however it reached us. */
export function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
}

/**
 * Fetch with a timeout and polite backoff.
 *
 * Returns non-2xx statuses rather than throwing, with two exceptions, both of
 * them cases where the status is news about us or the server rather than about
 * the resource: a 429 that outlived its backoff throws `RateLimitedError`, and
 * a 5xx that outlived its retries throws `TransientError`. Returning those made
 * them indistinguishable from a 404 to every caller that checks `response.ok`,
 * which is how a failing server came to be reported as a missing board.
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
// Zero is meaningful here — the suite turns the wait off with it — so these
// accept it, and only reject values that are not numbers at all.
const millis = (name: string, fallback: number): number => {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
};
const cooloffBaseMs = () => millis("BJS_HOST_COOLOFF_MS", 1_500);
const cooloffMaxMs = () => millis("BJS_HOST_COOLOFF_MAX_MS", 60_000);
/**
 * The longest a request will *wait out* a cooloff before giving up on it.
 *
 * Backing off hard is right; blocking on it is not. Consecutive refusals double
 * the wait to a minute, and a sweep holds several slots per host — so one
 * platform having a bad day used to take workers out of a run that has 126,000
 * other boards to read, and each of them sat for a minute to learn nothing.
 *
 * Past this cap the request fails fast as a rate limit instead. Nothing is lost
 * that was not already lost: `expandBoards` records a refused board as
 * throttled rather than unreachable, and the sweep reports the platform as
 * sampled. The difference is that the other twenty-five platforms keep moving.
 */
const hostWaitCapMs = () => millis("BJS_HOST_MAX_WAIT_MS", 10_000);
/** The longest wait a server's Retry-After can impose, so one header cannot silence a host for a day. */
const retryAfterMaxMs = () => millis("BJS_HOST_RETRY_AFTER_MAX_MS", 600_000);

/** A Retry-After header as a delay in milliseconds, in either form RFC 9110 allows (delay-seconds or an HTTP-date, which once past means now), capped; null when absent or malformed. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  const raw = value?.trim();
  if (!raw) return null;
  let ms: number;
  if (/^\d+$/.test(raw)) ms = Number(raw) * 1_000;
  else {
    // An HTTP-date names a weekday and a month; a bare number with junk after it does not, and Date.parse would read "12abc" as a year.
    if (!/[a-z]{3}/i.test(raw)) return null;
    const at = Date.parse(raw);
    if (Number.isNaN(at)) return null;
    ms = Math.max(0, at - now);
  }
  return Math.min(ms, retryAfterMaxMs());
}
const hostCooloff = new Map<string, { until: number; strikes: number; at: number }>();

/**
 * Origins whose connection pool is still held, since the last recycle.
 *
 * Node's `fetch` keeps an undici Pool per origin and never evicts an idle one.
 * That is the right trade for a server talking to a handful of hosts, and the
 * wrong one for a sweep: a third of the catalogue lives on per-employer
 * hostnames — every Workday tenant, BambooHR, Zoho, Personio and Breezy
 * customer is its own origin — so reading 126,623 boards accumulates tens of
 * thousands of pools that are never used again.
 *
 * Measured on a full sweep: live heap grew ~15 KB for every board read and
 * never plateaued, and a heap snapshot at 20,000 boards held 64,644 undici
 * objects (Client, Pool, URLContext, FixedQueue, WeakSessionCache) growing in
 * lockstep with the board count. Rotating the dispatcher reclaims 18.6 KB per
 * board, which is that growth.
 */
const originsHeld = new Set<string>();

/**
 * How many distinct origins to hold before recycling the pools.
 *
 * The cost of recycling is reconnecting to hosts still in use, so this wants to
 * be well above the number of origins a normal call touches and well below the
 * number a sweep accumulates. A sweep page is 50 boards; a thousand origins is
 * twenty pages of entirely new hosts.
 */
const recycleAfterOrigins = () => {
  const raw = Number(process.env.BJS_POOL_RECYCLE_ORIGINS);
  return Number.isFinite(raw) && raw > 0 ? raw : 1_000;
};

/**
 * Looked up per call, not once at import.
 *
 * Node installs the symbol lazily, on the first `fetch` — so at module load
 * there is nothing to find, and capturing it there produced a constant
 * `undefined` that turned every recycle into a silent no-op. The unit tests
 * did not catch it because they write the slot themselves.
 */
type DispatcherSlot = Record<symbol, { constructor: new () => unknown; close?: () => Promise<void> } | undefined>;

function dispatcherKey(): symbol | undefined {
  return Object.getOwnPropertySymbols(globalThis).find((sym) => String(sym).includes("undici.globalDispatcher"));
}

/**
 * Whether a dispatcher was already installed when this module loaded.
 *
 * If one was, the application configured it — a proxy, a client certificate, a
 * connection budget — and it is not ours to replace. Node creates its own
 * lazily on the first `fetch`, so the absence of one here is what tells us the
 * dispatcher that appears later is stock.
 */
/**
 * Whether the dispatcher slot was empty when this module made its first
 * request — the only moment at which an unconfigured dispatcher can be told
 * from a configured one.
 *
 * Checking at import is not enough: an application can install its own
 * dispatcher after this module loads and before it is first used, and a
 * configured Agent is indistinguishable from a stock one by constructor name.
 * Rebuilding it would drop its proxy, TLS and connection options and close the
 * original.
 *
 * Node creates its own only when something fetches. So if the slot is still
 * empty immediately before our first request, whatever appears is the one that
 * request caused, with nothing in it to lose. Anything already there belongs to
 * somebody else, whenever it arrived.
 *
 * `undefined` until that first request; `false` forever after if the slot was
 * occupied.
 */
let adoptable: boolean | undefined;

function noteFirstRequest(): void {
  if (adoptable !== undefined) return;
  const key = dispatcherKey();
  adoptable = key === undefined || (globalThis as unknown as DispatcherSlot)[key] === undefined;
  if (!adoptable) log.debug("connection pools not recycled: a dispatcher was already installed");
}

/** The dispatcher this module installed, and the only one it will ever close. */
let owned: { close?: () => Promise<void> } | undefined;

/**
 * Replaces the global connection pool, dropping every idle origin with it.
 *
 * Only ever a dispatcher this module created. The first version of this
 * rebuilt whatever it found with `new current.constructor()`, which review
 * caught: that discards the proxy, TLS, connection and authentication options
 * the instance was constructed with, and then closes the original. A
 * ProxyAgent would fail to construct at all without its URI, and a tuned Agent
 * would come back with materially different networking and no sign that
 * anything had changed.
 *
 * So the rule is ownership, not detection. If a dispatcher already existed when
 * this module loaded, the application owns it and nothing here touches it. If
 * one appeared afterwards it is Node's own, created lazily on first use with no
 * configuration to lose, and this adopts it by installing a replacement it can
 * account for. If anything later swaps that out, `owned` no longer matches and
 * recycling stops rather than trampling the new one.
 *
 * There is no supported API for any of this — Node does not export undici, and
 * closing the installed dispatcher without replacing it makes every later fetch
 * throw. Adding the npm `undici` package would mean a second copy of the
 * library and its own Agent class, which is a larger hazard than the symbol.
 * Every step is guarded; a Node that shapes this differently loses the
 * recycling, not the sweep.
 */
export function recycleConnectionPools(): boolean {
  originsHeld.clear();
  if (recyclingDisabled()) return false;
  if (adoptable !== true) return false;
  try {
    const key = dispatcherKey();
    if (key === undefined) return false;
    const slot = globalThis as unknown as DispatcherSlot;
    const current = slot[key];
    if (!current || typeof current.constructor !== "function") return false;
    // Anything but a stock Agent is carrying configuration by definition —
    // ProxyAgent, MockAgent, EnvHttpProxyAgent, a subclass of our own making.
    if (current.constructor.name !== "Agent") return false;
    // And once we own one, only ours: an application that installed its own
    // after us has taken the slot back, and keeps it.
    if (owned !== undefined && current !== owned) {
      adoptable = false;
      log.debug("connection pools not recycled: the dispatcher was replaced");
      return false;
    }

    const fresh = new current.constructor() as { close?: () => Promise<void> };
    slot[key] = fresh as never;
    owned = fresh;
    // Not awaited: a drain must not sit in front of the next request. A failure
    // leaves an old pool lingering, which is where we started.
    void current.close?.().catch(() => {});
    log.debug("recycled connection pools");
    return true;
  } catch (error) {
    log.debug("could not recycle connection pools", { error: String(error) });
    return false;
  }
}

/** Test seam: forgets which dispatcher this module installed. */
export function resetPoolRecycling(): void {
  owned = undefined;
  adoptable = undefined;
  originsHeld.clear();
}

/** An explicit way out, for a host where rotating pools is the wrong trade. */
function recyclingDisabled(): boolean {
  return process.env.BJS_POOL_RECYCLE === "off";
}

/** Counts an origin, and recycles once too many are being held. */
function noteOrigin(url: string): void {
  noteFirstRequest();
  // The real hostname: each subdomain is its own connection pool, whatever limit its platform shares.
  const host = hostnameOf(url);
  if (originsHeld.has(host)) return;
  originsHeld.add(host);
  if (originsHeld.size >= recycleAfterOrigins()) recycleConnectionPools();
}

/** Test seam, and a way for a long-lived process to forget an old sulk. */
export function resetHostCooloff(): void {
  hostCooloff.clear();
}

export function hostCooloffState(host: string): { until: number; strikes: number; at: number } | undefined {
  return hostCooloff.get(throttleScope(host.toLowerCase()));
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

/** The key a URL's host is throttled under; see `throttleScope`. */
function hostOf(url: string): string {
  return throttleScope(hostnameOf(url));
}

/** Platforms that serve every board from its own subdomain but enforce one rate limit across all of them, so their subdomains share a cool-off and a concurrency gate. */
const PLATFORM_WIDE_LIMITS = ["recruitee.com", "jobs.personio.de", "jobs.personio.com"];

/** The key a host is throttled under: the platform for those listed above, the hostname for everything else. */
function throttleScope(host: string): string {
  for (const platform of PLATFORM_WIDE_LIMITS) {
    if (host === platform || host.endsWith(`.${platform}`)) return platform;
  }
  return host;
}

/** Each consecutive 429 doubles the wait, a server's Retry-After lengthens it, and no refusal shortens a deadline already set; the first success clears it. */
export function noteHostThrottled(url: string, now = Date.now(), retryAfterMs: number | null = null): void {
  const host = hostOf(url);
  // Multiplicative decrease. A refusal is the only direct evidence we ever get
  // about what a host will tolerate, so it is worth reacting to sharply.
  const state = limitFor(host);
  state.limit = Math.max(Math.max(1, hostFloor()), Math.floor(state.limit / 2));
  state.successes = 0;
  // Strikes used to clear only on a success — but a host deep in cooloff is
  // barely asked, so it could not earn one, and a burst ten minutes ago still
  // counted against it. A refusal well after the last cooloff expired starts
  // the escalation again rather than continuing it.
  const previous = hostCooloff.get(host);
  const stale = previous ? now - previous.until > cooloffMaxMs() : false;
  const strikes = stale ? 1 : (previous?.strikes ?? 0) + 1;
  const base = cooloffBaseMs();
  const local = base <= 0 ? 0 : Math.min(base * 2 ** (strikes - 1), cooloffMaxMs());
  // The later of the local backoff, the server's own deadline, and a deadline an earlier answer already set: two refusals in flight together must not leave the shorter one standing.
  const until = Math.max(
    local ? now + local : 0,
    retryAfterMs !== null ? now + retryAfterMs : 0,
    stale ? 0 : (previous?.until ?? 0),
  );
  hostCooloff.set(host, { until, strikes, at: now });
}

/**
 * Notes a clean response, and clears the host's cooloff — but only if this
 * request is *evidence about the present*.
 *
 * Sixteen requests can be in flight at once, so a request that started before
 * a refusal can easily finish after it. Clearing unconditionally made the state
 * last-response-wins: one in-flight 200 wiped a cooloff a 429 had just
 * established, and the queue behind it resumed at full speed into a host that
 * had asked us to stop. So a success only counts against a cooloff it could
 * actually have observed — one established before the request began.
 *
 * @param startedAt When this request was sent. A success from before the
 *   current cooloff was set says nothing about whether the host is still busy.
 */
export function noteHostOk(url: string, startedAt = Date.now()): void {
  const host = hostOf(url);
  const cooloff = hostCooloff.get(host);
  if (cooloff && startedAt < cooloff.at) return;
  hostCooloff.delete(host);
  // Additive increase, and slowly: the cost of asking for one slot too many is
  // a 429 and a halving, so recovery should be much cheaper to get wrong than
  // the backoff was.
  const state = limitFor(host);
  const ceiling = Math.max(1, hostCeiling());
  if (state.limit >= ceiling) return;
  if (++state.successes >= RECOVERY_SUCCESSES) {
    state.successes = 0;
    state.limit = Math.min(ceiling, state.limit + 1);
  }
}

/**
 * How many requests may be in flight to one host at a time.
 *
 * The cooloff above is a reaction: it does nothing until a host has already
 * refused us. Nothing was *preventing* the burst that earns the first 429, and
 * the burst could be large — `expandBoards` reads four boards of a page at
 * once, `catalogSweep` runs eight pages at once, and some readers fan out again
 * per posting, so thirty-two-plus concurrent reads could land on one host
 * whenever the slice happened to be dominated by one platform. Measured while
 * benchmarking this repo: a sustained run tripped a platform's limit, and
 * throughput fell from 2,075 boards in 120s to 600 in 90s as the cooloff
 * doubled.
 *
 * One fixed number is wrong in both directions, and measurement says so.
 * Greenhouse took 32 concurrent reads for twelve seconds without a single 429,
 * while GoHire and Personio refused boards at a fraction of that — so a cap low
 * enough to protect the small vendors costs the large ones dearly. Capping a
 * single-platform sweep at six read 800 boards where the unbounded run read
 * 4,600, for the same jobs: a 5.75x tax to protect hosts that did not need it.
 *
 * So the limit is per host and it moves. Each host starts at the ceiling, halves
 * on a 429, and earns its way back one slot at a time on sustained success —
 * additive increase, multiplicative decrease, the same shape TCP uses and for
 * the same reason. A tolerant platform ends up near the ceiling; one that
 * refuses us walks down to the floor within a couple of responses and stays
 * there while it keeps refusing.
 *
 * Per host throughout, because a limit is per host: being slowed by Workable is
 * no reason to slow down against Greenhouse.
 */
/**
 * A number from the environment, or the default if it is not one.
 *
 * `Number("nonsense")` is NaN, and every comparison against NaN is false — so a
 * misspelled or mis-shell-quoted value did not raise anything, it silently
 * turned the limiter off entirely and let a sweep run unbounded. Found by
 * setting one of these to a file path by accident, which is exactly how it
 * would happen to somebody else.
 */
function envCount(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : fallback;
}

const hostCeiling = () => envCount("BJS_HOST_MAX_CONCURRENT", 16);
const hostFloor = () => envCount("BJS_HOST_MIN_CONCURRENT", 2);
/** Clean responses needed at the current limit before asking for one more slot. */
const RECOVERY_SUCCESSES = 20;

const hostLimits = new Map<string, { limit: number; successes: number }>();

function limitFor(host: string): { limit: number; successes: number } {
  const ceiling = Math.max(1, hostCeiling());
  let state = hostLimits.get(host);
  if (!state) {
    state = { limit: ceiling, successes: 0 };
    hostLimits.set(host, state);
  }
  // The ceiling is read per call so a test, or an operator, can change it
  // without restarting; a host already below it keeps what it has earned.
  state.limit = Math.min(state.limit, ceiling);
  return state;
}

export function hostLimitState(host: string): { limit: number; successes: number } | undefined {
  return hostLimits.get(host);
}

interface Waiter {
  resolve: () => void;
  cancelled: boolean;
}

interface HostGate {
  active: number;
  queue: Waiter[];
  /**
   * Start times handed out but not yet reached, and the last one actually
   * reached. Spacing has to be computed from both: from the pending ones so
   * concurrent acquirers take *different* slots rather than all taking this
   * one, and from the last real start so a request arriving after the queue
   * drains is still spaced from the one before it.
   *
   * Pending reservations are removed when they are consumed *and* when they are
   * cancelled, which is the whole point of holding them as a list. A single
   * "next slot" cursor could only ever give back the most recent reservation,
   * so an aborted sweep left the rest of its pacing behind for whatever asked
   * that host next.
   */
  pending: number[];
  lastStart: number;
}

const hostGates = new Map<string, HostGate>();

/** Test seam, and a way for a long-lived process to forget an old queue. */
export function resetHostGates(): void {
  for (const gate of hostGates.values()) {
    for (const waiter of gate.queue) waiter.resolve();
  }
  hostGates.clear();
  hostLimits.clear();
}

export function hostGateState(host: string): { active: number; queued: number } | undefined {
  const gate = hostGates.get(host);
  return gate ? { active: gate.active, queued: gate.queue.filter((w) => !w.cancelled).length } : undefined;
}

/** Wakes the first waiter still waiting; one that gave up while queued is skipped, or the slot would sit idle behind a live queue. */
function wakeNext(gate: HostGate): void {
  let next = gate.queue.shift();
  while (next?.cancelled) next = gate.queue.shift();
  next?.resolve();
}

/**
 * Takes a slot on this host, waiting for one if they are all busy.
 *
 * Returns the release. Callers must call it in a `finally`, or the host runs
 * out of slots and every later request to it waits forever.
 */
async function acquireHost(url: string, signal?: AbortSignal): Promise<() => void> {
  const host = hostOf(url);
  let gate = hostGates.get(host);
  if (!gate) {
    gate = { active: 0, queue: [], pending: [], lastStart: 0 };
    hostGates.set(host, gate);
  }

  // Re-read each loop: a 429 from a request already in flight can lower the
  // limit while this one is queued, and it should honour the new one.
  while (gate.active >= limitFor(host).limit) {
    if (signal?.aborted) throw signal.reason;
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve: () => {}, cancelled: false };
      // Left the queue the moment it is aborted, so a later release can never be spent waking a request that already gave up.
      const onAbort = () => {
        waiter.cancelled = true;
        const at = gate!.queue.indexOf(waiter);
        if (at >= 0) gate!.queue.splice(at, 1);
        reject(signal!.reason);
      };
      waiter.resolve = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      gate!.queue.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    // Woken and aborted in the same tick: the wakeup belongs to the next live waiter, not to this request.
    if (signal?.aborted) {
      wakeNext(gate);
      throw signal.reason;
    }
  }
  gate.active++;

  const release = () => {
    gate!.active--;
    wakeNext(gate!);
  };

  try {
    const begun = Date.now();
    // Waiting a minute for one board, while holding a slot, is never the best use of a worker that has 126,000 other boards to read; every sleep counts against the same cap.
    const cap = hostWaitCapMs();
    let readyAt = begun;
    for (;;) {
      const state = hostCooloff.get(host);
      // A host that has refused us gets its requests spaced as well as delayed, so the slots do not all fire at `until` in a herd that earns the next 429.
      const spacing = state && state.strikes > 0 ? cooloffBaseMs() : 0;
      const behind = spacing ? Math.max(gate.lastStart, ...(gate.pending.length ? gate.pending : [0])) + spacing : 0;
      readyAt = Math.max(Date.now(), state?.until ?? 0, behind);
      if (readyAt - begun > cap) throw new RateLimitedError(url);
      const wait = readyAt - Date.now();
      if (wait <= 0) break;
      gate.pending.push(readyAt);
      try {
        await sleep(wait, signal);
      } finally {
        // Removed whether the wait finished or was cancelled; `lastStart` only moves for a request that actually started, so an aborted sweep cannot pace an unrelated one.
        const at = gate.pending.indexOf(readyAt);
        if (at >= 0) gate.pending.splice(at, 1);
      }
      // A refusal that landed while this one slept can have moved the deadline; only an unmoved one lets it go.
      if ((hostCooloff.get(host)?.until ?? 0) <= Date.now()) break;
    }
    gate.lastStart = Math.max(gate.lastStart, readyAt);
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

/** One frame per counting scope, chained so a nested scope also credits its parent. */
interface RequestTally {
  n: number;
  parent?: RequestTally;
}

const requestTally = new AsyncLocalStorage<RequestTally>();

/**
 * Counts the network requests `fn` issues, at the point they are actually sent
 * — retries and redirect hops included, because those are requests the host
 * saw. A caller that counts candidates instead reported two for the three
 * fetches a Greenhouse posting takes when its structured API misses and the
 * page is read as a fallback.
 */
export async function withRequestCount<T>(fn: () => Promise<T>): Promise<{ result: T; requests: number }> {
  const tally: RequestTally = { n: 0, parent: requestTally.getStore() };
  const result = await requestTally.run(tally, fn);
  return { result, requests: tally.n };
}

/** What the requests in a scope were answered with: each response's status, 429 for a refusal by the host gate, 0 for a request that failed at the network. */
const responseLog = new AsyncLocalStorage<number[]>();

/** Runs `fn` and lists how its requests were answered, so a caller can tell a board that is not there from one it was not allowed to read. */
export async function withResponseLog<T>(fn: () => Promise<T>): Promise<{ result: T; statuses: number[] }> {
  const statuses: number[] = [];
  const result = await responseLog.run(statuses, fn);
  return { result, statuses };
}

function noteAnswer(status: number): void {
  responseLog.getStore()?.push(status);
}

function noteRequest(): void {
  for (let tally = requestTally.getStore(); tally; tally = tally.parent) tally.n++;
}

export async function httpFetch(url: string, options: FetchOptions = {}): Promise<Response> {
  // A request obeys both its own signal and whatever deadline or cancellation the work around it runs under; see deadline.ts.
  const signal = effectiveSignal(options.signal ?? undefined);
  const {
    timeoutMs = 15_000,
    retries = 2,
    signal: _explicit,
    redirect = "manual",
    publicOnly = true,
    method: firstMethod = "GET",
    body: firstBody,
    headers: firstHeaders = {},
    ...rest
  } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (shutdownSignal.aborted) throw shutdownSignal.reason;
    if (signal?.aborted) throw signal.reason;
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1), signal);
    let nextUrl = url;
    let hops = 0;
    let request: { method: string; body?: string; headers: Record<string, string> } = {
      method: firstMethod,
      body: firstBody,
      headers: firstHeaders,
    };
    try {
      while (hops < 8) {
        // Per host, and around the request itself: a redirect can cross hosts,
        // and the slot that matters is the one being asked right now.
        const release = await acquireHost(nextUrl, signal);
        // Checked again after the wait: a request queued behind a slot must not start once the host has gone away or its caller was cancelled.
        if (shutdownSignal.aborted) {
          release();
          throw shutdownSignal.reason;
        }
        if (signal?.aborted) {
          release();
          throw signal.reason;
        }
        const controller = new AbortController();
        // Set once the response goes back to the caller: from then on the timer bounds the body read, and its expiry cancels a body nobody reads.
        let handedOff = false;
        const onAbort = () => controller.abort(signal!.reason);
        const onShutdown = () => controller.abort(shutdownSignal.reason);
        const detach = () => {
          signal?.removeEventListener("abort", onAbort);
          shutdownSignal.removeEventListener("abort", onShutdown);
        };
        const requestUrl = nextUrl;
        const timer = setTimeout(() => {
          // A TimeoutError, not an AbortError: callers read an AbortError as their own deadline, and a slow body is a broken read worth retrying.
          controller.abort(
            handedOff
              ? new DOMException(`body not complete within ${timeoutMs}ms: ${requestUrl}`, "TimeoutError")
              : undefined,
          );
          if (handedOff) detach();
        }, timeoutMs);
        signal?.addEventListener("abort", onAbort, { once: true });
        shutdownSignal.addEventListener("abort", onShutdown, { once: true });
        const handOff = (response: Response): Response => {
          handedOff = true;
          // Bounded by the timer either way, so a CLI exit is never held up by a body it stopped caring about.
          timer.unref?.();
          const finish = () => {
            clearTimeout(timer);
            detach();
          };
          settlers.set(response, finish);
          // Redirects are followed here rather than by fetch, so a response that does not know where it landed is told, and callers reading `url` see the final address.
          if (!response.url) Object.defineProperty(response, "url", { value: nextUrl });
          return guardBody(response, controller.signal, finish);
        };
        const started = Date.now();
        // Counted here rather than at the top of the call: a redirect to a new
        // host opens a pool for that host too, and this is the only point every
        // origin actually contacted passes through.
        noteOrigin(nextUrl);
        noteRequest();
        try {
          const response = await fetch(nextUrl, {
            ...rest,
            method: request.method,
            ...(request.body === undefined ? {} : { body: request.body }),
            redirect,
            headers: { "user-agent": USER_AGENT, ...request.headers },
            signal: controller.signal,
            ...(publicOnly ? { dispatcher: publicOnlyDispatcher } : {}),
          } as RequestInit);
          log.debug("fetch", { url: nextUrl, status: response.status, ms: Date.now() - started });
          noteAnswer(response.status);
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            if (!location) return handOff(response);
            // Not read, so cancelled: an unread redirect body holds its socket until collected.
            await response.body?.cancel().catch(() => undefined);
            const target = new URL(location, nextUrl);
            assertRedirectAllowed(new URL(nextUrl), target, request.headers);
            await assertPublicRedirectUrl(target.toString());
            request = redirectedRequest(response.status, request);
            nextUrl = target.toString();
            hops++;
            continue;
          }
          if (response.status === 429)
            noteHostThrottled(nextUrl, Date.now(), parseRetryAfter(response.headers?.get("retry-after")));
          else if (response.ok) noteHostOk(nextUrl, started);
          if (response.status === 429 || response.status >= 500) {
            // Never read, so cancelled now rather than holding its socket through the backoff.
            await response.body?.cancel().catch(() => undefined);
            // A refusal whose cool-off outlasts what a caller will wait is deferred now, not after a retry sleep the host gate would refuse anyway.
            const until = response.status === 429 ? (hostCooloff.get(hostOf(nextUrl))?.until ?? 0) : 0;
            if (response.status === 429 && until - Date.now() > hostWaitCapMs()) throw new RateLimitedError(nextUrl);
            if (attempt < retries) break;
            if (response.status === 429) throw new RateLimitedError(nextUrl);
            // Retries are spent and the server is still failing. Returning the
            // 5xx here is what let a caller read it as an answer about the
            // resource: `!response.ok` is the same shape a 404 arrives in, so
            // the board became "wrong token or private" and was skipped for the
            // next five minutes. Say what actually happened instead.
            throw new TransientError(nextUrl, response.status);
          }
          return handOff(response);
        } finally {
          release();
          if (!handedOff) {
            clearTimeout(timer);
            detach();
          }
        }
      }
      throw new Error(`too many redirects: ${url}`);
    } catch (error) {
      // A refusal by the host gate never reached the host, and a network failure never got an answer; both are recorded so a scope can tell them from a 404.
      if (error instanceof RateLimitedError) noteAnswer(429);
      else if (!(error instanceof TransientError) && !(error instanceof RedirectRefusedError) && !isAbortError(error))
        noteAnswer(0);
      if (error instanceof RateLimitedError || error instanceof TransientError) throw error;
      if (error instanceof RedirectRefusedError) throw error;
      if (shutdownSignal.aborted) throw shutdownSignal.reason;
      if (signal?.aborted) throw signal.reason;
      lastError = error;
      log.debug("fetch failed", { url: nextUrl, error: String(error) });
      if (attempt >= retries) break;
    }
  }
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- rethrows whatever the last attempt threw, Error or not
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
  const { retries = 2, signal: _explicit, ...rest } = options;
  const signal = effectiveSignal(_explicit ?? undefined);
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw signal.reason;
    if (attempt > 0) await sleep(500 * 2 ** (attempt - 1), signal);
    try {
      // The inner call does not retry: this loop owns that, so a body failure
      // and a request failure cost the same number of attempts.
      const response = await httpFetch(url, { ...rest, signal, retries: 0 });
      // Already under the deadline: httpFetch guarded the body on the way out.
      const text = response.ok ? await response.text() : "";
      return { ok: response.ok, status: response.status, text };
    } catch (error) {
      // A rate limit is a decision about us and retrying it here would spend
      // the caller's budget arguing with a host that already said no.
      if (error instanceof RateLimitedError) throw error;
      // A refused redirect is refused again on every attempt.
      if (error instanceof RedirectRefusedError) throw error;
      if (shutdownSignal.aborted) throw shutdownSignal.reason;
      if (signal?.aborted) throw signal.reason;
      // A server error is worth another attempt, and this loop is where the
      // attempts live: the inner call was given retries: 0 precisely so that
      // one failure costs one attempt. Rethrowing here instead would have made
      // a 5xx the only failure this loop does not retry — including for the
      // large-board readers httpText exists to serve, where a dropped body is
      // routine (JobDiva's 916KB feed failed about one read in six).
      lastError = error;
      log.debug("fetch body failed", { url, attempt, error: String(error) });
    }
  }
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- rethrows whatever the last attempt threw, Error or not
  throw lastError ?? new Error(`fetch failed: ${url}`);
}

/** Reads a page until `enough` finds what it came for or `maxBytes` arrive, then drops the rest. */
export async function httpTextPrefix(
  url: string,
  options: FetchOptions & { maxBytes?: number; enough?: (text: string) => boolean } = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  const { maxBytes = 64 * 1024, enough, signal: _explicit, ...rest } = options;
  const signal = effectiveSignal(_explicit ?? undefined);
  const response = await httpFetch(url, { ...rest, signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    settle(response);
    return { ok: false, status: response.status, text: "" };
  }
  const reader = response.body?.getReader();
  // A stubbed response in a test may have no stream behind it.
  if (!reader) return { ok: true, status: response.status, text: withinBytes(await response.text(), maxBytes) };
  // Cancelling the reader settles a read in flight, so a deadline ends the loop rather than waiting on the socket.
  const onAbort = () => void reader.cancel(signal?.reason).catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < maxBytes && !enough?.(text)) {
      const { done, value } = await reader.read();
      if (done) {
        // The body ended inside the cap, so whatever the decoder held back is a whole character.
        text += decoder.decode();
        break;
      }
      // One chunk can be far larger than what is left, so it is cut to fit before it is decoded.
      const chunk = value.subarray(0, maxBytes - bytes);
      bytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    settle(response);
  }
  if (signal?.aborted) throw signal.reason;
  return { ok: true, status: response.status, text: withinBytes(text, maxBytes) };
}

/** The longest run of whole characters within `maxBytes`; a malformed byte decodes to a three-byte U+FFFD. */
function withinBytes(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > maxBytes) return text.slice(0, end);
    end += character.length;
  }
  return text;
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
