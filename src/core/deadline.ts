import { AsyncLocalStorage } from "node:async_hooks";

/**
 * An ambient deadline that every request under it obeys.
 *
 * The vendor leg carries its deadline by hand, because it makes two requests
 * from one function. The catalog sweep cannot: it reaches the network through
 * expandBoards, which dispatches to forty-odd per-platform readers, and each of
 * those calls httpFetch or httpText directly — around thirty call sites, none
 * of which has any business knowing about a caller's budget. Threading a signal
 * through all of them would be a large, mechanical change that a new reader
 * would silently omit, and an omitted one is invisible: the sweep still returns
 * boards, just slowly, which is exactly the failure this is meant to prevent.
 *
 * So the signal travels in async context instead. AsyncLocalStorage follows an
 * await chain and a mapLimit's concurrency alike, so everything a sweep does is
 * under the sweep's clock without a single reader having heard of it, and
 * nothing outside the scope is affected.
 *
 * Two things to know about it:
 *
 * - An explicit `signal` in FetchOptions is combined with this one, so a
 *   request's own deadline can only stop it sooner, never outlive a cancel.
 * - A request coalesced by RequestCache is shared, so a caller *outside* the
 *   scope that joins a request started inside it inherits the abort. That
 *   degrades one board read into a retryable failure for the second caller
 *   rather than a wrong answer, and the alternative — never sharing a request
 *   made under a deadline — costs every sweep the coalescing that removes 11
 *   requests in 18.
 */
const store = new AsyncLocalStorage<AbortSignal>();

/** The deadline in force here, if any. */
export function currentDeadline(): AbortSignal | undefined {
  return store.getStore();
}

/** A request's own signal combined with the deadline in force, so neither can be escaped by passing the other. */
export function effectiveSignal(explicit: AbortSignal | undefined): AbortSignal | undefined {
  const ambient = store.getStore();
  if (!explicit || explicit === ambient) return explicit ?? ambient;
  return ambient ? AbortSignal.any([explicit, ambient]) : explicit;
}

/** Runs `fn` under an external abort signal (e.g. MCP client cancellation). */
export async function withAbortSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  if (!signal) return fn();
  if (signal.aborted) throw signal.reason;
  return store.run(withParent(signal), fn);
}

/** `signal` combined with whatever deadline already governs this scope, so a nested scope can only ever stop sooner. */
function withParent(signal: AbortSignal): AbortSignal {
  const parent = store.getStore();
  return parent ? AbortSignal.any([parent, signal]) : signal;
}

/**
 * Runs `fn` under a deadline of `budgetMs`, aborting whatever is still in
 * flight when it expires. `undefined` runs `fn` with no deadline at all, which
 * is what an exhaustive sweep wants.
 */
export async function withDeadline<T>(budgetMs: number | undefined, fn: () => Promise<T>): Promise<T> {
  if (budgetMs === undefined) return fn();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  // Never a reason on its own to keep the process alive.
  timer.unref?.();
  try {
    return await store.run(withParent(controller.signal), fn);
  } finally {
    clearTimeout(timer);
  }
}
