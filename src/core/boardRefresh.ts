/** Keeping the board catalog current, without anyone having to ask. */
import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";

import { discoverHackerNewsBoards } from "./hackerNews.js";
import { discoverBlueskyBoards } from "./bluesky.js";
import { learnedEnabled } from "./learnedBoards.js";
import { log } from "../log.js";
import { withFileLock } from "./compactFile.js";

export type BoardSourceId = "hacker-news" | "bluesky";

export const BOARD_SOURCE_IDS: BoardSourceId[] = ["hacker-news", "bluesky"];

/** How long a board source stays current. */
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a refresh waits for another session to finish writing the schedule; the write is a few hundred bytes. */
const REFRESH_LOCK_WAIT_MS = 1_000;

/** Validated once: a non-finite or non-positive TTL would make every source permanently stale. */
function configuredTtlMs(raw = process.env.BJS_BOARD_REFRESH_TTL_MS): number {
  if (raw === undefined || raw === "") return DEFAULT_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    log.warn("BJS_BOARD_REFRESH_TTL_MS is not a positive number; using the 24h default", { value: raw });
    return DEFAULT_TTL_MS;
  }
  return parsed;
}

export const REFRESH_TTL_MS = configuredTtlMs();
export { configuredTtlMs };

export interface RefreshRecord {
  /** When the last attempt finished, epoch ms. */
  last_run_at: number;
  /** Whether that attempt succeeded. A failure still records, so it can back off. */
  ok: boolean;
  /** Boards kept, i.e. that answered when probed. */
  boards: number;
  /** Requests the attempt spent, whether or not they answered. */
  requests: number;
  /** Of those, how many answered. Zero with a non-zero cost is a total outage. */
  succeeded: number;
  /** Warnings the attempt raised, capped so a bad day cannot grow the file. */
  warnings: string[];
}

export type RefreshState = Partial<Record<BoardSourceId, RefreshRecord>>;

/** Warnings kept per source. A failing API can raise one per query. */
export const MAX_RECORDED_WARNINGS = 10;

/** Where the schedule lives. */
export function refreshStatePath(): string {
  const configured = process.env.BJS_BOARD_REFRESH_STATE;
  if (configured && configured !== "off") return configured;
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "briansjobsearch", "board-refresh.json");
}

/** Whether refreshes may run at all. */
export function refreshEnabled(): boolean {
  return learnedEnabled() && process.env.BJS_BOARD_REFRESH !== "off";
}

/** A record only counts if every field is the type the rest of this module assumes. */
function validRecord(value: unknown): value is RefreshRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.last_run_at === "number" &&
    Number.isFinite(r.last_run_at) &&
    typeof r.ok === "boolean" &&
    typeof r.boards === "number" &&
    typeof r.requests === "number" &&
    typeof r.succeeded === "number" &&
    Array.isArray(r.warnings) &&
    r.warnings.every((w) => typeof w === "string")
  );
}

export function readRefreshState(path = refreshStatePath()): RefreshState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    // Every field is validated, not just the wrapper: `{"hacker-news":{}}` is valid JSON and an invalid record, and it used to reach `new Date(undefined)`.
    const state: RefreshState = {};
    for (const source of BOARD_SOURCE_IDS) {
      const record = (parsed as Record<string, unknown>)[source];
      if (validRecord(record)) state[source] = record;
    }
    return state;
  } catch {
    // No file yet is the normal case on a first run, and a corrupt one is not worth failing a search over — the worst case is one extra refresh.
    return {};
  }
}

/** Merges this run's records into the schedule on disk under the shared lock, keeping the newest record per source, so two sessions refreshing at once never erase each other's runs. */
export function mergeRefreshState(state: RefreshState, path = refreshStatePath()): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    /* the write below reports the failure */
  }
  const merged = withFileLock(path, REFRESH_LOCK_WAIT_MS, () => {
    const onDisk = readRefreshState(path);
    const next: RefreshState = { ...onDisk };
    for (const source of BOARD_SOURCE_IDS) {
      const mine = state[source];
      const theirs = onDisk[source];
      if (mine && (!theirs || mine.last_run_at >= theirs.last_run_at)) next[source] = mine;
    }
    writeRefreshState(next, path);
    return true;
  });
  // Losing the schedule costs an extra refresh, not a search.
  if (!merged)
    log.info("board refresh schedule is locked by another session; this run's record was not saved", { path });
}

export function writeRefreshState(state: RefreshState, path = refreshStatePath()): void {
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    // Written beside the file and renamed over it, so a crash mid-write leaves the old schedule rather than a half-written one.
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      /* the temp file may never have been created */
    }
    // Losing the schedule costs an extra refresh, not a search.
    log.info("could not write the board refresh schedule", { path, error: String(error) });
  }
}

export interface SourceStatus {
  source: BoardSourceId;
  /** False when it has never run, or ran longer ago than the TTL. */
  current: boolean;
  last_run_at: string | null;
  age_ms: number | null;
  ttl_ms: number;
  ok: boolean | null;
  boards: number | null;
  requests: number | null;
  succeeded: number | null;
  warnings: string[];
}

/** What each board source's schedule looks like right now. */
export function boardRefreshStatus(
  now = Date.now(),
  path = refreshStatePath(),
): {
  enabled: boolean;
  ttl_ms: number;
  sources: SourceStatus[];
  stale: BoardSourceId[];
} {
  const state = readRefreshState(path);
  const sources = BOARD_SOURCE_IDS.map((source): SourceStatus => {
    const record = state[source];
    const age = record ? now - record.last_run_at : null;
    return {
      source,
      current: age !== null && age < REFRESH_TTL_MS,
      last_run_at: record ? new Date(record.last_run_at).toISOString() : null,
      age_ms: age,
      ttl_ms: REFRESH_TTL_MS,
      ok: record?.ok ?? null,
      boards: record?.boards ?? null,
      requests: record?.requests ?? null,
      succeeded: record?.succeeded ?? null,
      warnings: record?.warnings ?? [],
    };
  });
  return {
    enabled: refreshEnabled(),
    ttl_ms: REFRESH_TTL_MS,
    sources,
    stale: sources.filter((s) => !s.current).map((s) => s.source),
  };
}

export interface RefreshDeps {
  hackerNews?: typeof discoverHackerNewsBoards;
  bluesky?: typeof discoverBlueskyBoards;
  now?: () => number;
  path?: string;
}

export interface RefreshResult {
  refreshed: BoardSourceId[];
  skipped: BoardSourceId[];
  records: RefreshState;
}

/** One refresh at a time, process-wide. */
let inFlight: Promise<RefreshResult> | null = null;

/** The in-flight refresh, if one is running. Exposed for tests and status. */
export function refreshInFlight(): boolean {
  return inFlight !== null;
}

async function runSource(source: BoardSourceId, deps: RefreshDeps): Promise<RefreshRecord> {
  const now = deps.now ?? Date.now;
  try {
    if (source === "hacker-news") {
      const result = await (deps.hackerNews ?? discoverHackerNewsBoards)({});
      return {
        last_run_at: now(),
        // Both discoverers absorb individual failures into warnings and resolve normally, so "it returned" is not "it worked": a run where every query failed would otherwise be recorded as a success and suppress any retry for the whole TTL.
        ok: result.meta.queries === 0 || result.meta.succeeded > 0,
        boards: result.boards.length,
        // Attempted, not answered: a query that 500s still cost a request, and reporting only successes understates what a bad run spent.
        requests: result.meta.queries,
        succeeded: result.meta.succeeded,
        warnings: result.warnings.slice(0, MAX_RECORDED_WARNINGS),
      };
    }
    const result = await (deps.bluesky ?? discoverBlueskyBoards)({});
    return {
      last_run_at: now(),
      ok: result.meta.feeds === 0 || result.meta.succeeded > 0,
      boards: result.boards.length,
      requests: result.meta.requests,
      succeeded: result.meta.succeeded,
      warnings: result.warnings.slice(0, MAX_RECORDED_WARNINGS),
    };
  } catch (error) {
    // A failed refresh still records its time, so a source that is down does not get retried on every single search.
    return {
      last_run_at: now(),
      ok: false,
      boards: 0,
      requests: 0,
      succeeded: 0,
      warnings: [`${source} refresh failed: ${String(error)}`],
    };
  }
}

/** Refresh whichever board sources are stale, and record what happened. */
export async function refreshStaleBoardSources(deps: RefreshDeps = {}): Promise<RefreshResult> {
  if (inFlight) return inFlight;
  const path = deps.path ?? refreshStatePath();
  const now = deps.now ?? Date.now;

  if (!refreshEnabled()) {
    return { refreshed: [], skipped: [...BOARD_SOURCE_IDS], records: {} };
  }

  const run = (async (): Promise<RefreshResult> => {
    const state = readRefreshState(path);
    const refreshed: BoardSourceId[] = [];
    const skipped: BoardSourceId[] = [];

    for (const source of BOARD_SOURCE_IDS) {
      const record = state[source];
      if (record && now() - record.last_run_at < REFRESH_TTL_MS) {
        skipped.push(source);
        continue;
      }
      state[source] = await runSource(source, deps);
      refreshed.push(source);
    }

    if (refreshed.length) mergeRefreshState(state, path);
    log.info("board refresh", { refreshed, skipped });
    return { refreshed, skipped, records: state };
  })();

  inFlight = run;
  try {
    return await run;
  } finally {
    inFlight = null;
  }
}

/** Start a refresh if one is due, and return immediately. */
export function refreshBoardSourcesInBackground(deps: RefreshDeps = {}): void {
  if (!refreshEnabled() || inFlight) return;
  void refreshStaleBoardSources(deps).catch((error) => {
    log.info("background board refresh failed", { error: String(error) });
  });
}

/** Test seam: forget the in-flight refresh. */
export function resetBoardRefresh(): void {
  inFlight = null;
}
