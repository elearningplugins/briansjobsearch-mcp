import { log } from "../log.js";

/**
 * Boards already read, kept for the rest of the session.
 *
 * A sweep of the catalog is a hundred and twenty-six thousand fetches and an
 * hour and a half. Almost all of that is spent *fetching*: a board comes back
 * whole, so the titles a caller asked about were filtered out of postings that
 * were already in hand. Searching the same catalog again for a different role
 * therefore re-downloads everything to filter data it already had, and a second
 * question costs another ninety minutes. That is indefensible.
 *
 * So a board's postings are kept here after it is read. What makes this safe is
 * that the caller states how stale an answer it will accept, and the default is
 * none at all: expand_boards asks for live data, so "what went up in the last
 * hour" is never answered from memory. A sweep asks for something older on
 * purpose, because a ninety-minute sweep is already a snapshot — the boards it
 * read first are an hour and a half old by the time it ends.
 *
 * In memory, bounded, and gone when the process is. It stores no more than the
 * postings a board just served, and every posting still carries the timestamp
 * the ATS gave it.
 */

/** Boards kept. Beyond this the least recently used is dropped. */
export const BOARD_CACHE_MAX = 40_000;

interface Entry<T> {
  postings: T;
  at: number;
}

const entries = new Map<string, Entry<unknown>>();
let hits = 0;
let misses = 0;

/**
 * The postings a board served, if they are new enough for this caller.
 *
 * `maxAgeMs` of zero means the caller wants live data and the cache is skipped
 * entirely — which is the default everywhere that answers a freshness question.
 */
export function cachedPostings<T>(key: string, maxAgeMs: number, now = Date.now()): T | null {
  if (!(maxAgeMs > 0)) return null;
  const entry = entries.get(key);
  if (!entry || now - entry.at > maxAgeMs) {
    misses++;
    return null;
  }
  // Re-inserting marks it most recently used, so a board every search touches
  // is not evicted by one sweep of boards nothing asks for twice.
  entries.delete(key);
  entries.set(key, entry);
  hits++;
  return entry.postings as T;
}

/** Keeps what a board served. An empty board is an answer worth keeping too. */
export function rememberPostings<T>(key: string, postings: T, now = Date.now()): void {
  // A board that answers is no longer a board that failed.
  unreachable.delete(key);
  entries.delete(key);
  entries.set(key, { postings, at: now });
  while (entries.size > BOARD_CACHE_MAX) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/**
 * How long a board that would not answer is left alone.
 *
 * Short, because a board is far more likely to come back than a posting is to
 * be un-posted — but not zero: a sweep that re-times-out on two dozen dead
 * boards spends more on them than on every board that worked. Measured at
 * fourteen seconds of a nineteen-second second search.
 */
const UNREACHABLE_TTL_MS = 5 * 60_000;

const unreachable = new Map<string, number>();

/** True when this board failed recently enough that trying again is a waste. */
export function cachedUnreachable(key: string, now = Date.now()): boolean {
  const at = unreachable.get(key);
  if (at === undefined) return false;
  if (now - at > UNREACHABLE_TTL_MS) {
    unreachable.delete(key);
    return false;
  }
  return true;
}

/** Notes that a board would not answer. */
/**
 * Forgets that a board would not answer.
 *
 * `rememberPostings` clears this for the key it stores under, which is not
 * enough once one board has two keys. A read that fetched descriptions stores
 * under `token:text`, so a failure recorded against the bare token outlives it
 * and can still short-circuit a later cache-enabled request for the plain
 * variant — the board having demonstrably answered in between.
 */
export function forgetUnreachable(key: string): void {
  unreachable.delete(key);
}

export function rememberUnreachable(key: string, now = Date.now()): void {
  unreachable.set(key, now);
  while (unreachable.size > BOARD_CACHE_MAX) {
    const oldest = unreachable.keys().next().value;
    if (oldest === undefined) break;
    unreachable.delete(oldest);
  }
}

export function boardCacheStats(): { boards: number; hits: number; misses: number } {
  return { boards: entries.size, hits, misses };
}

/** Test seam, and a way for a caller to insist on a clean read of everything. */
export function resetBoardCache(): void {
  entries.clear();
  unreachable.clear();
  hits = 0;
  misses = 0;
  log.debug("board cache cleared");
}
