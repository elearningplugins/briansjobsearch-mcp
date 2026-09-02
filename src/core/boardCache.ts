import zlib from "node:zlib";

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

/**
 * Bytes of postings kept, which is the bound that actually protects the heap.
 *
 * A count is the wrong unit for a cache whose entries run from a hundred bytes
 * to a megabyte. 40,000 was chosen as "more boards than a sweep will read", and
 * it is — but it never engages, because the heap fills first: an exhaustive
 * sweep died of an out-of-memory abort at 24,400 boards, two fifths of the way
 * to a bound it could not reach. Both bounds now apply, and this is the one
 * that bites.
 *
 * 256MB against a default 4.5GB heap leaves the sweep itself room. Postings
 * flattened on the way in cost about 5KB a board, so this holds roughly fifty
 * thousand boards — more than the count bound, which is what a count bound
 * should have meant all along.
 */
export const BOARD_CACHE_MAX_BYTES = Number(process.env.BJS_BOARD_CACHE_MAX_BYTES) || 256 * 1024 * 1024;

interface Entry {
  /**
   * The postings, as brotli-compressed JSON.
   *
   * Board listings repeat almost everything: one company name across every
   * posting, one workplace value, a location drawn from a handful, and an
   * apply_url whose first 46 of ~55 characters are identical on every row.
   *
   * Measured on 235 real Greenhouse boards, counting heapUsed and arrayBuffers
   * with collection forced either side — the payload alone is not what an entry
   * costs, and an earlier version of this comment quoted it as though it were:
   *
   *   compressed        79 KB retained
   *   uncompressed   2,059 KB retained
   *
   * The benchmark puts the compressed strategy at roughly its own noise floor
   * over 200 boards, so treat that as "small enough to stop mattering" rather
   * than as a precise ratio.
   *
   * A Buffer owns its bytes and cannot be a SlicedString, so this also does
   * what `flatten` was added to do — an entry can no longer pin the document it
   * was parsed out of. `flatten` stays for callers who hold postings outside
   * the cache.
   */
  packed: Buffer;
  /**
   * Whether `packed` is brotli or plain JSON.
   *
   * The policy can change between a write and a read — the benchmark does
   * exactly that — and decompressing plain JSON throws
   * ERR__ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET, which is an unhelpful way to
   * learn that an entry was written under a different setting. The entry says
   * what it is.
   */
  compressed: boolean;
  at: number;
  /** An upper bound on what the entry retains: payload plus the floor above. */
  bytes: number;
}

/**
 * Compression level, and the one number here worth arguing about.
 *
 * Brotli defaults to quality 11, which is built for compressing a file once and
 * serving it a million times. This is the opposite: written once per board,
 * read at most a few times. Measured on a 55KB board listing:
 *
 *   quality   size    compress    a full 126,623-board sweep
 *      0     2,210 B   0.08 ms    10 s
 *      2       943 B   0.17 ms    21 s
 *      5       944 B   0.31 ms    39 s
 *      9       900 B   1.20 ms    152 s
 *     11       873 B  168.81 ms   5.9 hours
 *
 * Quality 2 gives up 8% of the size against the default and buys back a
 * thousandfold in time. Quality 0 is three times faster again and more than
 * twice as large, which is the wrong side of the trade for a cache whose whole
 * purpose is fitting more boards in the same budget.
 */
const BROTLI_OPTIONS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 2 } };

/**
 * A deliberately generous floor for what an entry costs beyond its payload.
 *
 * Not a measurement of overhead — a bound on it. The payload is exact, but what
 * sits around it is not: the Buffer object, the Map entry, the key, and above
 * all the slack in whichever pool the copy lands in, which moves with the size
 * of the entry and the state of the allocator.
 *
 * Measured with forced collection, counting heapUsed and arrayBuffers together,
 * identical on Node 24.4.1 and 24.11.0:
 *
 *   entry shape        retained    payload    overhead needed
 *   1 posting            393 B       43 B          350 B
 *   10 postings        1,928 B      147 B        1,781 B
 *   200 postings       1,192 B      749 B          443 B
 *
 * The first attempt at this used 182, calibrated from a single shape, and would
 * have under-counted a ten-posting board by nearly six times. A cache budget
 * that under-reports is the one thing this must not be, because it is what
 * keeps a sweep inside its heap — so the constant covers the worst shape
 * measured, with margin, and the counter over-reports everywhere instead.
 *
 * The cost of being wrong in this direction is holding fewer boards than we
 * could. The cost of being wrong in the other is the out-of-memory abort this
 * cache was rewritten to prevent.
 */
export const BOARD_CACHE_ENTRY_OVERHEAD_BYTES = 2_048;

/**
 * Compresses, and copies the result into memory sized for it.
 *
 * `brotliCompressSync` returns a small view onto a scratch allocation of its
 * own — 16KB on some Node 24 builds, 64KB on others — and keeping the view
 * keeps the whole thing. Storing what zlib returned held about 16.6KB an entry
 * here and 44KB on CI, which at the 40,000-entry bound is gigabytes while the
 * byte counter reads single-digit megabytes.
 *
 * `Buffer.allocUnsafeSlow` rather than `Buffer.from`, which was the first fix
 * and worked only by luck of the allocator: `Buffer.from` copies into Node's
 * shared pool, and where zlib takes its scratch from that same pool the copy
 * pins the whole 64KB block it landed in. It passed here and held 44KB an entry
 * in CI. `allocUnsafeSlow` allocates exactly the bytes asked for, outside the
 * pool, so an entry owns its own memory and nothing else — which is also the
 * only version of this that can be asserted without asking a collector or
 * knowing which Node is running.
 */
export function pack(json: Buffer): Buffer {
  if (!policy.compress) return json;
  const compressed = zlib.brotliCompressSync(json, BROTLI_OPTIONS);
  const exact = Buffer.allocUnsafeSlow(compressed.byteLength);
  compressed.copy(exact);
  return exact;
}


const entries = new Map<string, Entry>();
let hits = 0;
let misses = 0;
let bytes = 0;

/**
 * A copy of `value` holding no string that is a view into a larger one.
 *
 * This is the whole reason a board cost 198KB to keep and only 5KB to hold. A
 * 300-character snippet is carved out of the board's entire HTTP response, and
 * V8 does not copy those characters: `slice` returns a SlicedString pointing
 * into the parent, so retaining the snippet retains the several hundred
 * kilobytes of HTML it was cut from. Every posting on every board pinned its
 * source document, and the sweep accumulated megabytes of markup it had already
 * parsed and thrown away, disguised as short strings. Measured over 188 real
 * boards: 38.0MB retained, of which 1.0MB was the postings.
 *
 * Copying through a Buffer forces a fresh flat string, which lets the parent go.
 * Same characters, same comparisons, no parent.
 */
export function flatten<T>(value: T): T {
  if (typeof value === "string") {
    // Short strings are stored inline or flat already; copying them is pure
    // cost. V8's threshold for a SlicedString is 13 characters.
    // utf16le, not utf8: a posting that carries a lone surrogate — scraped
    // markup does — survives a UTF-16 round trip unchanged, where UTF-8 would
    // silently replace it with U+FFFD. Copying a string must not edit it.
    return (
      value.length < 13 ? value : Buffer.from(value, "utf16le").toString("utf16le")
    ) as unknown as T;
  }
  if (Array.isArray(value)) return value.map(flatten) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) out[key] = flatten(v);
    return out as unknown as T;
  }
  return value;
}

/** Roughly what an entry retains: two bytes a character, plus per-object slack. */
export function approximateBytes(value: unknown): number {
  if (typeof value === "string") return value.length * 2;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (Array.isArray(value)) {
    let total = 16;
    for (const item of value) total += approximateBytes(item);
    return total;
  }
  if (value && typeof value === "object") {
    let total = 32;
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      total += key.length * 2 + approximateBytes(v);
    }
    return total;
  }
  return 0;
}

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
  // 0.10ms a board against a fetch of hundreds: a hit is still overwhelmingly
  // cheaper than the request it saves.
  const json = entry.compressed ? zlib.brotliDecompressSync(entry.packed) : entry.packed;
  return JSON.parse(json.toString("utf8")) as T;
}

/**
 * How much of a board is worth keeping, and in what form.
 *
 * Injected so the alternatives can be measured against real boards rather than
 * argued about — see scripts/bench-board-cache-memory.mjs. Shipping behaviour is
 * the default: flatten, keep everything the board served.
 */
export interface BoardCachePolicy {
  /**
   * Compress entries on the way in.
   *
   * Off is for measurement rather than production: an uncompressed entry is
   * materially larger — 2,059KB against 79KB retained over 235 real boards —
   * and buys only a readable buffer.
   */
  compress: boolean;
  /** Narrow what is kept per board. Identity by default. */
  keep?: <T>(postings: T) => T;
  /** Byte budget. Defaults to BOARD_CACHE_MAX_BYTES. */
  maxBytes: number;
}

let policy: BoardCachePolicy = { compress: true, maxBytes: BOARD_CACHE_MAX_BYTES };

export function setBoardCachePolicy(next: Partial<BoardCachePolicy>): void {
  policy = { ...policy, ...next };
}

export function resetBoardCachePolicy(): void {
  policy = { compress: true, maxBytes: BOARD_CACHE_MAX_BYTES };
}

/** Keeps what a board served. An empty board is an answer worth keeping too. */
export function rememberPostings<T>(key: string, postings: T, now = Date.now()): void {
  // A board that answers is no longer a board that failed.
  unreachable.delete(key);
  const existing = entries.get(key);
  if (existing) {
    bytes -= existing.bytes;
    entries.delete(key);
  }
  // Flattened on the way in, so what the map holds is the postings and not the
  // documents they were parsed out of.
  const kept = policy.keep ? policy.keep(postings) : postings;
  const json = Buffer.from(JSON.stringify(kept), "utf8");
  /**
   * Copied out of what zlib hands back, which is not the size it claims.
   *
   * `brotliCompressSync` returns a short Buffer that is a *view* onto its own
   * 16,384-byte scratch allocation, and every call gets a fresh one. Keeping the
   * result keeps all 16KB: measured over 20,000 entries, 1.08MB of logical
   * bytes retained 312.51MB of ArrayBuffers — about 16.6KB an entry, and at the
   * 40,000-entry bound roughly 625MB while the byte counter read under 1MB. It
   * would have made this cache larger than the objects it replaced.
   *
   * `Buffer.from` copies into Node's shared pool, which brings the same 20,000
   * entries down to 239 bytes each.
   */
  const packed = pack(json);
  const size = packed.byteLength + BOARD_CACHE_ENTRY_OVERHEAD_BYTES;
  entries.set(key, { packed, compressed: policy.compress, at: now, bytes: size });
  bytes += size;
  evict();
}

/** Oldest first, until both bounds are satisfied. */
function evict(): void {
  while (entries.size > BOARD_CACHE_MAX || bytes > policy.maxBytes) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    const entry = entries.get(oldest);
    if (entry) bytes -= entry.bytes;
    entries.delete(oldest);
    // One entry larger than the whole budget would otherwise loop forever
    // deleting itself.
    if (!entries.size) break;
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

export function boardCacheStats(): { boards: number; hits: number; misses: number; bytes: number } {
  return { boards: entries.size, hits, misses, bytes };
}

/** Test seam, and a way for a caller to insist on a clean read of everything. */
export function resetBoardCache(): void {
  entries.clear();
  unreachable.clear();
  hits = 0;
  misses = 0;
  bytes = 0;
  log.debug("board cache cleared");
}
