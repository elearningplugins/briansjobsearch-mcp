import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { log } from "../log.js";
import { shippedCatalog } from "./catalog.js";
import type { CatalogRow } from "./catalog.js";
import { isExcludedBoard } from "./sources.js";

/**
 * Boards this tool has actually reached, remembered so it never has to find
 * them again.
 *
 * The shipped catalog is a snapshot: it holds what the dataset held on export
 * day and changes only when someone re-exports it. That leaves a gap with a
 * sharp edge. Numentica posts on Zoho Recruit at `numentica.zohorecruit.com`;
 * its board was reachable in five seconds the moment someone said the name,
 * and a "Dynamics 365" search found nothing, because search ranks on
 * accumulated links and the catalog had never heard of the company. Nothing
 * remembered the board afterwards either, so the next run would fail the same
 * way.
 *
 * This is the other half of the catalog, and it runs the opposite direction:
 * the export decays as it ages, while this compounds as the tool is used. A
 * board found once — by a search hit, by name, by anything — is one request
 * away forever after.
 *
 * The same line holds as for the shipped catalog, and it is the whole reason
 * this is not a job database: **boards, never postings**. A record is a
 * platform, a token, a name and two dates. No title, no timestamp, no salary,
 * nothing about a job. A stale record costs one wasted request; it cannot
 * produce a wrong answer.
 */
export interface LearnedBoard {
  source: string;
  token: string;
  name: string;
  /** When this board was first reached. */
  first_seen: string;
  /** When it was last reached. */
  last_seen: string;
}

/** What a caller hands in — the dates are this module's business. */
export interface BoardSighting {
  source: string;
  token: string;
  name?: string;
}

/**
 * How many boards to keep.
 *
 * A bound is still the difference between a memory and a crawl log that grows
 * until someone notices — but the first bound was set as if the store filled
 * with discoveries. It does not. A sweep reads the shipped catalog, so without
 * the guard below it re-learned every board it read: one run left 19,991
 * entries the catalog already held against 6 it did not, and the LRU then
 * evicted 67 of that run's 69 genuinely new boards. The cap was spent entirely
 * on redundancy.
 *
 * With `alreadyShipped` filtering those out, this holds only what the export
 * lacks, which grows at the pace of discovery rather than of reading. Two
 * hundred thousand records is roughly thirty megabytes at the ~152 bytes a
 * record measures, and the file is read and parsed whole on load, so this is
 * sized to be far past any deduplicated store while still parsing quickly.
 */
export const LEARNED_BOARDS_MAX = 200_000;

/** JSON Lines: appending one board is one line, so concurrent runs cannot corrupt each other's writes. */
export function serializeLearned(boards: LearnedBoard[]): string {
  return boards.map((b) => JSON.stringify(b)).join("\n") + (boards.length ? "\n" : "");
}

/** Parses the file, skipping anything unreadable — a half-written line must not cost the rest. */
export function parseLearned(text: string): LearnedBoard[] {
  const out: LearnedBoard[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<LearnedBoard>;
      if (!parsed?.source || !parsed?.token) continue;
      out.push({
        source: String(parsed.source),
        token: String(parsed.token),
        name: String(parsed.name ?? ""),
        first_seen: String(parsed.first_seen ?? ""),
        last_seen: String(parsed.last_seen ?? ""),
      });
    } catch {
      // A corrupt line is a corrupt line, not a corrupt file.
    }
  }
  return out;
}

/** Keeps the most recently seen boards, so the bound drops what is least likely to still exist. */
export function pruneLearned(boards: LearnedBoard[], max = LEARNED_BOARDS_MAX): LearnedBoard[] {
  if (boards.length <= max) return boards;
  return [...boards]
    .sort((a, b) => Date.parse(b.last_seen || "0") - Date.parse(a.last_seen || "0"))
    .slice(0, max);
}

/**
 * Folds new sightings into what is already known.
 *
 * A board seen again keeps its first sighting and moves its last: the pair is
 * what lets a caller weigh a record that has not been confirmed in months.
 */
export function mergeLearned(existing: LearnedBoard[], incoming: LearnedBoard[], now: number): LearnedBoard[] {
  const stamp = new Date(now).toISOString();
  const byKey = new Map<string, LearnedBoard>();
  for (const board of existing) {
    if (!board.token.trim()) continue;
    byKey.set(`${board.source}:${board.token}`, board);
  }

  for (const board of incoming) {
    const token = board.token.trim();
    if (!token || !board.source) continue;
    const key = `${board.source}:${token}`;
    const known = byKey.get(key);
    if (!known) {
      byKey.set(key, {
        source: board.source,
        token,
        name: board.name ?? "",
        first_seen: board.first_seen || stamp,
        last_seen: board.last_seen || stamp,
      });
      continue;
    }
    byKey.set(key, {
      ...known,
      // A later sighting often carries the company's real name where the first
      // one only had a token.
      name: board.name?.trim() ? board.name : known.name,
      first_seen: known.first_seen || board.first_seen || stamp,
      last_seen: board.last_seen || stamp,
    });
  }

  return pruneLearned([...byKey.values()]);
}

/**
 * Presents learned boards as catalog rows.
 *
 * Industry and country stay empty on purpose. The dataset knows a company's
 * industry; a board we merely reached does not, and inventing one would make it
 * match filters it has no business matching — which is how a hint index starts
 * telling lies.
 */
export function learnedFromCatalogRows(boards: LearnedBoard[]): CatalogRow[] {
  return boards.map((b) => ({
    source: b.source as CatalogRow["source"],
    token: b.token,
    name: b.name,
    industry: "",
    country: "",
  }));
}

/** Where the file lives. Outside the package, which may be read-only. */
export function learnedPath(): string {
  const configured = process.env.BJS_LEARNED_BOARDS;
  if (configured && configured !== "off") return configured;
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "briansjobsearch", "learned-boards.jsonl");
}

/** Off switch, for anyone who wants the tool to remember nothing. */
export function learnedEnabled(): boolean {
  return process.env.BJS_LEARNED_BOARDS !== "off";
}

export function readLearned(path = learnedPath()): LearnedBoard[] {
  const index = indexes.get(path);
  // What this process has learned but not yet re-read is still learned.
  if (index) return [...index.values()];
  try {
    return parseLearned(readFileSync(path, "utf8"));
  } catch {
    // No file yet is the normal case on a first run.
    return [];
  }
}

/**
 * The keys the shipped export already holds, built once for the process.
 *
 * Deliberately reads the *shipped* rows, never the merged ones: `loadCatalog`
 * folds learned boards back in, so comparing against those would compare the
 * store against itself and never filter anything.
 *
 * Cached in a plain module-level set rather than against the catalog array,
 * because the array identity churns in exactly the situation this is called
 * from. Recording a board bumps the learned version, which makes the next
 * `loadCatalog` re-merge and hand back fresh rows — so a per-array cache
 * missed on every call and rebuilt 126,401 keys each time, turning a sweep
 * into quadratic work. The export itself is a file that does not change while
 * the process runs, so once is right.
 */
let shippedKeys: Set<string> | null = null;

/** Test seam: forget the memoised key set. Called by `resetCatalogCache`. */
export function resetShippedKeyCache(): void {
  shippedKeys = null;
}

function alreadyShipped(key: string): boolean {
  try {
    if (!shippedKeys) {
      shippedKeys = new Set(shippedCatalog().map((r) => `${r.source}:${r.token}`));
    }
    return shippedKeys.has(key);
  } catch {
    // No catalog is not a reason to forget a board. Learning everything is the
    // old behaviour, which is safe — just wasteful.
    return false;
  }
}

/**
 * Remembers the boards a run reached.
 *
 * Never throws. Learning is a side benefit of a run, and a read-only install,
 * a full disk or a locked file must not cost the caller the jobs it just found.
 */
export function recordLearnedBoards(
  sightings: BoardSighting[],
  opts: { path?: string; now?: number; max?: number; shipped?: (key: string) => boolean } = {},
): void {
  if (!sightings.length) return;
  if (!opts.path && !learnedEnabled()) return;
  const path = opts.path ?? learnedPath();
  const now = opts.now ?? Date.now();
  const max = opts.max ?? LEARNED_BOARDS_MAX;

  const shipped = opts.shipped ?? alreadyShipped;

  try {
    const index = loadIndex(path);
    const added: LearnedBoard[] = [];

    for (const sighting of sightings) {
      const token = (sighting.token ?? "").trim();
      if (!token || !sighting.source) continue;
      const key = `${sighting.source}:${token}`;
      // The export already holds this one, so remembering it buys nothing and
      // costs an eviction. See LEARNED_BOARDS_MAX: this is what keeps the cap
      // spent on boards the catalog lacks.
      if (shipped(key)) continue;
      const known = index.get(key);
      if (known) {
        // Seen again. Worth knowing, not worth a disk write: the file is a
        // list of boards, and this board is already on it.
        known.last_seen = new Date(now).toISOString();
        if (!known.name && sighting.name) known.name = sighting.name;
        continue;
      }
      const record: LearnedBoard = {
        source: sighting.source,
        token,
        name: sighting.name ?? "",
        first_seen: new Date(now).toISOString(),
        last_seen: new Date(now).toISOString(),
      };
      index.set(key, record);
      added.push(record);
      version++;
    }

    if (!added.length) return;

    mkdirSync(dirname(path), { recursive: true });
    if (index.size > max) {
      // The set is bounded, so an append-only file has to be compacted
      // sometimes. Rare, because it only happens once the cap is passed.
      const kept = pruneLearned([...index.values()], max);
      index.clear();
      for (const board of kept) index.set(`${board.source}:${board.token}`, board);
      writeFileSync(path, serializeLearned(kept));
      appendedSince.set(path, 0);
    } else {
      // The common case, and the whole point: what is new is appended, and
      // what was already there is not read, merged or rewritten. Re-reading a
      // three-megabyte file on every board expansion cost about a second per
      // fifty boards, and grew worse as the file did.
      appendFileSync(path, serializeLearned(added));
      appendedSince.set(path, (appendedSince.get(path) ?? 0) + added.length);
    }
    log.debug("learned boards", { path, added: added.length, total: index.size });
  } catch (error) {
    log.debug("could not record learned boards", { path, error: String(error) });
  }
}

/**
 * The learned set, read from disk once per path and then kept.
 *
 * Reading is the expensive half — parsing every line of a file that grows all
 * session — and it only has to happen once, because this process is the only
 * thing writing it.
 */
const indexes = new Map<string, Map<string, LearnedBoard>>();
const appendedSince = new Map<string, number>();

/**
 * Bumped whenever a board is learned, so anything holding a merged copy of the
 * catalog can tell that it is out of date without re-reading the file.
 */
let version = 0;
export function learnedVersion(): number {
  return version;
}

function loadIndex(path: string): Map<string, LearnedBoard> {
  const existing = indexes.get(path);
  if (existing) return existing;
  const index = new Map<string, LearnedBoard>();
  for (const board of parseLearned(safeRead(path))) {
    // A later line for the same board wins on last_seen but keeps the first
    // sighting, which is what an append-only file means by an update.
    const known = index.get(`${board.source}:${board.token}`);
    index.set(`${board.source}:${board.token}`, {
      ...board,
      first_seen: known?.first_seen || board.first_seen,
      name: board.name || known?.name || "",
    });
  }
  indexes.set(path, index);
  return index;
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Test seam: forget the in-memory index, so the next read comes from disk. */
export function resetLearnedCache(): void {
  indexes.clear();
  appendedSince.clear();
  version++;
}

function sameBoards(a: LearnedBoard[], b: LearnedBoard[]): boolean {
  return a.length === b.length && a.every((board, i) => board.source === b[i]?.source && board.token === b[i]?.token && board.last_seen === b[i]?.last_seen);
}

function changedAny(existing: LearnedBoard[], merged: LearnedBoard[]): boolean {
  return existing.some((board) => {
    const after = merged.find((m) => m.source === board.source && m.token === board.token);
    return !after || after.last_seen !== board.last_seen || after.name !== board.name;
  });
}

/**
 * A board offered back to the shipped catalog.
 *
 * Identity only, and deliberately without the dates the local file keeps: a
 * learned list is a record of which companies someone looked at and when, which
 * is a job hunt described in public. Contributing must never carry that, which
 * is also why nothing here is ever uploaded on its own — a person exports this
 * file, reads it, and decides.
 */
export interface BoardContribution {
  source: string;
  token: string;
  name: string;
}

/**
 * The boards worth offering: everything learned that the shipped export does
 * not already hold, in a stable order so two people's files diff cleanly.
 */
export function learnedContribution(learned: LearnedBoard[], shipped: CatalogRow[]): BoardContribution[] {
  const known = new Set(shipped.map((r) => `${r.source}:${r.token}`));
  return learned
    .filter((b) => b.token.trim() && !known.has(`${b.source}:${b.token}`))
    .map((b) => ({ source: b.source, token: b.token, name: b.name }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.token.localeCompare(b.token));
}

/**
 * Folds contributed boards into an export.
 *
 * The dataset row always wins where both have a board: it carries an industry
 * and a country that a contributed row cannot know. A contributed board keeps
 * both fields empty rather than guessing — an invented industry would make it
 * match filters it has no business matching, which is how a hint index starts
 * telling lies.
 */
export function mergeContributions(dataset: CatalogRow[], contributions: BoardContribution[]): CatalogRow[] {
  const known = new Set(dataset.map((r) => `${r.source}:${r.token}`));
  const added: CatalogRow[] = [];
  for (const entry of contributions) {
    if (!entry?.source) throw new Error(`contributed board has no source: ${JSON.stringify(entry)}`);
    if (!entry?.token?.trim()) throw new Error(`contributed board has no token: ${JSON.stringify(entry)}`);
    const key = `${entry.source}:${entry.token}`;
    if (known.has(key)) continue;
    // A contribution file arrives from whoever ran a sweep, and an excluded
    // board is excluded for everyone. Without this, any user who reached
    // ashby:careerswift.ai would contribute it straight back into the shipped
    // catalog, and the decision would have to be made again every release.
    if (isExcludedBoard(entry.source, entry.token)) continue;
    known.add(key);
    added.push({
      source: entry.source as CatalogRow["source"],
      token: entry.token,
      name: entry.name ?? "",
      industry: "",
      country: "",
    });
  }
  return [...dataset, ...added];
}


/**
 * The boards a run learned, written up for a maintainer.
 *
 * The export file is for merging; this is for a person to read and decide on —
 * an issue body, a pull request description, a message. It carries the same
 * thing the file does and nothing more: boards, never postings, so it stays
 * safe to post somewhere public even though the file it came from is a record
 * of what somebody searched for.
 */
export function contributionReport(
  boards: BoardContribution[],
  context: { catalogVersion: string; found: number; total: number },
): string | null {
  if (!boards.length) return null;

  const bySource = new Map<string, BoardContribution[]>();
  for (const board of boards) {
    const list = bySource.get(board.source) ?? [];
    list.push(board);
    bySource.set(board.source, list);
  }

  const lines: string[] = [
    `Found ${boards.length} board(s) that catalog ${context.catalogVersion} does not have, ` +
      `out of ${context.total.toLocaleString()} it does.`,
    "",
    "These are boards this tool reached and read — a platform and a token, nothing about any posting.",
    "",
  ];

  for (const [source, list] of [...bySource].sort((a, b) => b[1].length - a[1].length)) {
    lines.push(`**${source} (${list.length})**`, "");
    for (const board of list.slice(0, 50)) {
      lines.push(`- \`${board.token}\`${board.name ? ` — ${board.name}` : ""}`);
    }
    if (list.length > 50) lines.push(`- …and ${list.length - 50} more`);
    lines.push("");
  }

  lines.push(
    "To merge these into the shipped catalog:",
    "",
    "```sh",
    "npm run catalog:export -- --merge boards.json",
    "```",
    "",
    "<details><summary>boards.json</summary>",
    "",
    "```json",
    JSON.stringify(boards, null, 2),
    "```",
    "",
    "</details>",
  );
  return lines.join("\n");
}
