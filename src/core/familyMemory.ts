import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

interface FamilyRecord {
  source: string;
  token: string;
  family: string;
  last_matched: string;
}

const indexes = new Map<string, Map<string, FamilyRecord>>();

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
  const index = new Map<string, FamilyRecord>();
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // No file yet is the normal case.
  }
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
  indexes.set(path, index);
  return index;
}

function prune(index: Map<string, FamilyRecord>): FamilyRecord[] {
  const byFamily = new Map<string, FamilyRecord[]>();
  for (const record of index.values()) {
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
  const stamp = new Date(opts.now ?? Date.now()).toISOString();

  try {
    const index = load(path);
    const added: FamilyRecord[] = [];
    for (const board of boards) {
      if (!board?.source || !board?.token) continue;
      const record: FamilyRecord = { source: board.source, token: board.token, family, last_matched: stamp };
      const k = key(record);
      const known = index.get(k);
      index.set(k, record);
      // Already known: worth refreshing in memory, not worth a disk write.
      if (!known) added.push(record);
    }
    if (!added.length) return;

    mkdirSync(dirname(path), { recursive: true });
    const perFamily = [...index.values()].filter((r) => r.family === family).length;
    if (perFamily > FAMILY_MEMORY_MAX) {
      const kept = prune(index);
      index.clear();
      for (const record of kept) index.set(key(record), record);
      writeFileSync(path, kept.map((r) => JSON.stringify(r)).join("\n") + "\n");
    } else {
      appendFileSync(path, added.map((r) => JSON.stringify(r)).join("\n") + "\n");
    }
    log.debug("family memory", { family, added: added.length });
  } catch (error) {
    // A memory that cannot be written costs a slower sweep, never an error.
    log.debug("could not record family matches", { path, error: String(error) });
  }
}

/** The boards known to have carried this family, as `source:token` keys. */
export function boardsForFamily(family: string | null, opts: { path?: string } = {}): Set<string> {
  if (!family) return new Set();
  if (!opts.path && !enabled()) return new Set();
  const index = load(opts.path ?? memoryPath());
  const out = new Set<string>();
  for (const record of index.values()) {
    if (record.family === family) out.add(`${record.source}:${record.token}`);
  }
  return out;
}

/**
 * How many boards on each platform have carried this family.
 *
 * The same records `boardsForFamily` returns, counted by source rather than
 * listed. A per-board hint answers "read this board first"; this answers "read
 * this *platform* first", which is the only thing that helps on the boards the
 * memory has never seen — and on a first sweep that is all of them but a few
 * thousand.
 *
 * Counts only. Turning them into an order needs the catalog's own board counts
 * to divide by, which live in catalog.ts; see `sourceRankFromMemory`.
 */
export function sourceCountsForFamily(family: string | null, opts: { path?: string } = {}): Map<string, number> {
  const counts = new Map<string, number>();
  if (!family) return counts;
  if (!opts.path && !enabled()) return counts;
  const index = load(opts.path ?? memoryPath());
  for (const record of index.values()) {
    if (record.family !== family) continue;
    counts.set(record.source, (counts.get(record.source) ?? 0) + 1);
  }
  return counts;
}

/**
 * The same boards, with the ones known for this family first.
 *
 * A permutation and never a filter: every board is still read, because a board
 * this has never seen carry a QA role is exactly where an unseen QA role would
 * be. All this buys is finding some of them sooner.
 */
export function orderByFamily(boards: BoardRef[], family: string | null, opts: { path?: string } = {}): BoardRef[] {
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
}
