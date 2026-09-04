/**
 * Keeping the board catalog current, without anyone having to ask.
 *
 * Hacker News and Bluesky do not answer a search. They acquire board ids —
 * role-independent, query-independent facts about which companies publish a
 * board and where — which then enter later catalog loads through the learned
 * store. Running them per search was wrong twice over: the same 144 Algolia
 * queries and 25 feed requests were repeated for every role, and the boards
 * they found could not help the run that paid for them, because a board
 * learned mid-sweep is read on the next sweep, not this one.
 *
 * So they run on a clock instead. A search checks whether the board sources are
 * stale and, if they are, starts a refresh in the background and carries on —
 * it does not wait, and it says so rather than implying the run included them.
 * What the refresh learns is in the catalog by the next search.
 *
 * Coalescing matters here more than it looks: two searches starting a second
 * apart must not both fire 169 requests at two APIs. One refresh runs, and the
 * second caller joins the one already in flight.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

import { discoverHackerNewsBoards } from "./hackerNews.js";
import { discoverBlueskyBoards } from "./bluesky.js";
import { learnedEnabled } from "./learnedBoards.js";
import { log } from "../log.js";

export type BoardSourceId = "hacker-news" | "bluesky";

export const BOARD_SOURCE_IDS: BoardSourceId[] = ["hacker-news", "bluesky"];

/**
 * How long a board source stays current.
 *
 * Both are cheap to be wrong about in one direction only: a stale catalog
 * misses boards that exist, which is the failure this whole tool is about, and
 * a too-eager refresh spends 169 requests on two public APIs that owe us
 * nothing. A day is the compromise — the HN thread is monthly and gains
 * comments daily, and the Bluesky feeds turn over faster but repeat heavily.
 */
export const REFRESH_TTL_MS = Number(process.env.BJS_BOARD_REFRESH_TTL_MS ?? 24 * 60 * 60 * 1000);

export interface RefreshRecord {
  /** When the last attempt finished, epoch ms. */
  last_run_at: number;
  /** Whether that attempt succeeded. A failure still records, so it can back off. */
  ok: boolean;
  /** Boards kept, i.e. that answered when probed. */
  boards: number;
  /** Requests the attempt spent, so the cost is observable rather than guessed. */
  requests: number;
  /** Warnings the attempt raised, capped so a bad day cannot grow the file. */
  warnings: string[];
}

export type RefreshState = Partial<Record<BoardSourceId, RefreshRecord>>;

/** Warnings kept per source. A failing API can raise one per query. */
export const MAX_RECORDED_WARNINGS = 10;

/**
 * Where the schedule lives.
 *
 * Beside the learned boards, and for the same reason: the package directory may
 * be read-only, and this is state about a machine rather than about the code.
 */
export function refreshStatePath(): string {
  const configured = process.env.BJS_BOARD_REFRESH_STATE;
  if (configured && configured !== "off") return configured;
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "briansjobsearch", "board-refresh.json");
}

/**
 * Whether refreshes may run at all.
 *
 * Tied to the learned store: with persistence off there is nowhere for a
 * discovered board to go, so a refresh would spend 169 requests to learn
 * something it must immediately forget.
 */
export function refreshEnabled(): boolean {
  return learnedEnabled() && process.env.BJS_BOARD_REFRESH !== "off";
}

export function readRefreshState(path = refreshStatePath()): RefreshState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as RefreshState;
  } catch {
    // No file yet is the normal case on a first run, and a corrupt one is not
    // worth failing a search over — the worst case is one extra refresh.
    return {};
  }
}

export function writeRefreshState(state: RefreshState, path = refreshStatePath()): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch (error) {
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
  warnings: string[];
}

/** What each board source's schedule looks like right now. */
export function boardRefreshStatus(now = Date.now(), path = refreshStatePath()): {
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

/**
 * One refresh at a time, process-wide.
 *
 * Not a nicety: two searches a second apart would otherwise each fire 144
 * Algolia queries and 25 feed requests at two public APIs, and the second set
 * would learn precisely nothing the first did not.
 */
let inFlight: Promise<RefreshResult> | null = null;

/** The in-flight refresh, if one is running. Exposed for tests and status. */
export function refreshInFlight(): boolean {
  return inFlight !== null;
}

async function runSource(
  source: BoardSourceId,
  deps: RefreshDeps,
): Promise<RefreshRecord> {
  const now = deps.now ?? Date.now;
  try {
    if (source === "hacker-news") {
      const result = await (deps.hackerNews ?? discoverHackerNewsBoards)({});
      return {
        last_run_at: now(),
        ok: true,
        boards: result.boards.length,
        requests: result.meta.queries,
        warnings: result.warnings.slice(0, MAX_RECORDED_WARNINGS),
      };
    }
    const result = await (deps.bluesky ?? discoverBlueskyBoards)({});
    return {
      last_run_at: now(),
      ok: true,
      boards: result.boards.length,
      requests: result.meta.requests,
      warnings: result.warnings.slice(0, MAX_RECORDED_WARNINGS),
    };
  } catch (error) {
    // A failed refresh still records its time, so a source that is down does
    // not get retried on every single search.
    return {
      last_run_at: now(),
      ok: false,
      boards: 0,
      requests: 0,
      warnings: [`${source} refresh failed: ${String(error)}`],
    };
  }
}

/**
 * Refresh whichever board sources are stale, and record what happened.
 *
 * Never throws: this runs beside a search, and a board source being down must
 * cost the catalog its freshness, not the caller their results.
 */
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

    if (refreshed.length) writeRefreshState(state, path);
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

/**
 * Start a refresh if one is due, and return immediately.
 *
 * Deliberately does not wait. A board learned now is in the catalog for the
 * next search, not this one — the catalog slice for a run in progress has
 * already been chosen — so making the caller wait would buy nothing but
 * latency. The status line says which run the boards will reach.
 */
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
