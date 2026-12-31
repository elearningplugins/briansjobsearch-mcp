import { mkdirSync, readFileSync } from "node:fs";
import { appendUnderLock, compactUnderLock } from "./compactFile.js";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";

/**
 * Which boards have ever carried a kind of role.
 *
 * A sweep of the catalog reads a hundred and twenty-six thousand boards in no
 * particular order, and almost none of them will ever carry the role being
 * looked for: a QA search reads every dental practice and haulage firm in the
 * list before it reaches the software companies. Nothing in the catalog can
 * tell them apart, because the catalog knows a board's platform and token and
 * nothing about what it posts.
 *
 * This is the one thing a run learns that could. A board that carried a QA role
 * once is worth reading first next time — so a sweep spends its first minute
 * where the answer probably is, instead of its ninetieth.
 *
 * **It is deliberately the thinnest possible version of that.** A record is a
 * board, a family, and a date: no title, no company, no posting, no URL,
 * nothing that could be presented to anyone as a job. And it may only ever
 * *reorder* a sweep — never filter one, never shorten one, and never be
 * reported as a finding. A board that carried QA roles last year and none now
 * is read first and yields nothing, which costs one request and misleads
 * nobody.
 *
 * That is what keeps it on the right side of the line the catalog draws. It is
 * still the first thing here derived from what a posting *said*, and it should
 * stay the last.
 */

/** Boards kept per family. Beyond this the stalest is dropped. */
export const FAMILY_MEMORY_MAX = 5_000;

/** A board not matched within this many days (a quarter) no longer orders a sweep, and is dropped when the file is next rewritten. */
export const FAMILY_MEMORY_MAX_AGE_DAYS = 91;

/** A known board's date is written again once it is this old, so a board that keeps matching never ages out. */
const REFRESH_AFTER_DAYS = 30;

const DAY_MS = 86_400_000;

/** Whether a record matched within the window; an unreadable date is treated as stale. */
function current(record: FamilyRecord, now: number): boolean {
  const at = Date.parse(record.last_matched);
  return Number.isFinite(at) && now - at <= FAMILY_MEMORY_MAX_AGE_DAYS * DAY_MS;
}

interface FamilyRecord {
  source: string;
  token: string;
  family: string;
  last_matched: string;
}

const indexes = new Map<string, Map<string, FamilyRecord>>();
/** Lines each file held when loaded plus those appended since, so a file of refreshed duplicates is compacted. */
const lineCounts = new Map<string, number>();
/** When each record's date last reached the file, per file; the in-memory date moves on every match, so it cannot say when a write is due. */
const persistedAt = new Map<string, Map<string, number>>();

function persisted(path: string): Map<string, number> {
  let map = persistedAt.get(path);
  if (!map) persistedAt.set(path, (map = new Map<string, number>()));
  return map;
}

/** Records the dates these records now have on disk. */
function notePersisted(path: string, records: Iterable<FamilyRecord>): void {
  const map = persisted(path);
  for (const record of records) map.set(key(record), Date.parse(record.last_matched));
}

function memoryPath(): string {
  const configured = process.env.BJS_FAMILY_MEMORY;
  if (configured && configured !== "off") return configured;
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "briansjobsearch", "matched-boards.jsonl");
}

function enabled(): boolean {
  return process.env.BJS_FAMILY_MEMORY !== "off";
}

function key(record: { source: string; token: string; family: string }): string {
  return `${record.family}|${record.source}:${record.token}`;
}

function load(path: string): Map<string, FamilyRecord> {
  const existing = indexes.get(path);
  if (existing) return existing;
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // No file yet is the normal case.
  }
  const index = parseRecords(text);
  indexes.set(path, index);
  lineCounts.set(path, text.split("\n").filter((line) => line.trim()).length);
  notePersisted(path, index.values());
  return index;
}

/** One record per family and board, later lines winning; a half-written line costs only itself. */
function parseRecords(text: string): Map<string, FamilyRecord> {
  const index = new Map<string, FamilyRecord>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<FamilyRecord>;
      if (!parsed?.source || !parsed?.token || !parsed?.family) continue;
      const record: FamilyRecord = {
        source: String(parsed.source),
        token: String(parsed.token),
        family: String(parsed.family),
        last_matched: String(parsed.last_matched ?? ""),
      };
      index.set(key(record), record);
    } catch {
      // A half-written line costs only itself.
    }
  }
  return index;
}

function prune(index: Map<string, FamilyRecord>, now: number): FamilyRecord[] {
  const byFamily = new Map<string, FamilyRecord[]>();
  for (const record of index.values()) {
    if (!current(record, now)) continue;
    const list = byFamily.get(record.family) ?? [];
    list.push(record);
    byFamily.set(record.family, list);
  }
  const kept: FamilyRecord[] = [];
  for (const list of byFamily.values()) {
    list.sort((a, b) => Date.parse(b.last_matched || "0") - Date.parse(a.last_matched || "0"));
    kept.push(...list.slice(0, FAMILY_MEMORY_MAX));
  }
  return kept;
}

/**
 * Notes that these boards carried a role of this family.
 *
 * Appended, not rewritten: a sweep records as it goes, and re-reading the file
 * each time is what made the learned-boards file cost a second a page.
 */
export function recordFamilyMatches(
  boards: BoardRef[],
  family: string | null,
  opts: { path?: string; now?: number } = {},
): void {
  if (!family || !boards.length) return;
  if (!opts.path && !enabled()) return;
  const path = opts.path ?? memoryPath();
  const now = opts.now ?? Date.now();
  const stamp = new Date(now).toISOString();

  try {
    const index = load(path);
    const added: FamilyRecord[] = [];
    for (const board of boards) {
      if (!board?.source || !board?.token) continue;
      const record: FamilyRecord = { source: board.source, token: board.token, family, last_matched: stamp };
      const k = key(record);
      const known = index.get(k);
      // A newer match a parallel run already recorded is kept.
      if (known && Date.parse(known.last_matched) >= now) continue;
      index.set(k, record);
      // Written recently: worth refreshing in memory, not worth a disk write; written long enough ago to age out, written again.
      const age = now - (persisted(path).get(k) ?? -Infinity);
      if (!known || !(age < REFRESH_AFTER_DAYS * DAY_MS)) added.push(record);
    }
    if (!added.length) return;

    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // Appended first, so a compaction below starts from a file that already holds this process's additions.
    appendUnderLock(path, added.map((r) => JSON.stringify(r)).join("\n") + "\n");
    notePersisted(path, added);
    const lines = (lineCounts.get(path) ?? 0) + added.length;
    lineCounts.set(path, lines);
    const perFamily =
      index.size > FAMILY_MEMORY_MAX ? [...index.values()].filter((r) => r.family === family).length : index.size;
    // Rewritten when a family is over its cap, when records have aged out, or when refreshed dates have doubled the file.
    const aged = [...index.values()].some((r) => !current(r, now));
    if (perFamily > FAMILY_MEMORY_MAX || aged || lines > 2 * index.size + 100) {
      // Rebuilt from the file as it is now, so matches another session appended since this one loaded it are kept.
      compactUnderLock(path, (onDisk) => {
        const merged = parseRecords(onDisk);
        for (const [k, record] of index) {
          const disk = merged.get(k);
          if (!disk || Date.parse(record.last_matched || "0") > Date.parse(disk.last_matched || "0"))
            merged.set(k, record);
        }
        const kept = prune(merged, now);
        index.clear();
        for (const record of kept) index.set(key(record), record);
        lineCounts.set(path, kept.length);
        persisted(path).clear();
        notePersisted(path, kept);
        return kept.map((r) => JSON.stringify(r)).join("\n") + "\n";
      });
    }
    log.debug("family memory", { family, added: added.length });
  } catch (error) {
    // A memory that cannot be written costs a slower sweep, never an error.
    log.debug("could not record family matches", { path, error: String(error) });
  }
}

/** The boards known to have carried this family, as `source:token` keys. */
export function boardsForFamily(family: string | null, opts: { path?: string; now?: number } = {}): Set<string> {
  if (!family) return new Set();
  if (!opts.path && !enabled()) return new Set();
  const index = load(opts.path ?? memoryPath());
  const now = opts.now ?? Date.now();
  const out = new Set<string>();
  for (const record of index.values()) {
    // Only boards matched within the window, so stale entries cannot dilute the boards read first.
    if (record.family === family && current(record, now)) out.add(`${record.source}:${record.token}`);
  }
  return out;
}

/**
 * The same boards, with the ones known for this family first.
 *
 * A permutation and never a filter: every board is still read, because a board
 * this has never seen carry a QA role is exactly where an unseen QA role would
 * be. All this buys is finding some of them sooner.
 */
export function orderByFamily(
  boards: BoardRef[],
  family: string | null,
  opts: { path?: string; now?: number } = {},
): BoardRef[] {
  return orderByKnown(boards, boardsForFamily(family, opts));
}

/**
 * The ordering itself, given the set of known boards.
 *
 * Separate so a caller that already has the set — a sweep looks it up once for
 * a hundred thousand boards — does not read it again per page.
 */
export function orderByKnown(boards: BoardRef[], known: Set<string>): BoardRef[] {
  if (!known.size) return boards;
  const first: BoardRef[] = [];
  const rest: BoardRef[] = [];
  for (const board of boards) {
    (known.has(`${board.source}:${board.token}`) ? first : rest).push(board);
  }
  return [...first, ...rest];
}

/** Test seam. */
export function resetFamilyMemory(): void {
  indexes.clear();
  lineCounts.clear();
  persistedAt.clear();
}
