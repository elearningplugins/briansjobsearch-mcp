import type { Job } from "./types.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import { getSweepStore } from "./sweepStore.js";
import type { LegStatus, LegUpdate, LegState } from "./legStatus.js";

/**
 * Long sweeps, started and then watched.
 *
 * A sweep of the whole catalog is a hundred and twenty-six thousand boards and
 * the better part of an hour. A tool call cannot hold that open: an MCP result
 * arrives once, at the end, so a caller waiting on one sees nothing for an hour
 * and then everything at once — which is the same as seeing nothing, because
 * nobody waits.
 *
 * So a sweep is started and answers straight away with a handle, and what it
 * has found is readable at any moment. A caller polls every few seconds and
 * prints what is new, which is what makes a long search bearable to watch.
 *
 * The state is a running process's own memory: no disk, nothing between
 * restarts, and nothing about a posting kept beyond the run that found it.
 */
export type SweepStatus = "running" | "done" | "failed" | "rejected" | "cancelled";

export type { LegStatus, LegUpdate, LegState };

/** Default 24h; sweeps expire from memory after this unless still running. */
export const SWEEP_TTL_MS = Number(process.env.BJS_SWEEP_TTL_MS ?? 24 * 60 * 60 * 1000);

/** Warnings kept per sweep. A crawl of 126,000 boards can raise thousands. */
export const MAX_SWEEP_VIEW_WARNINGS = 50;

export interface SweepRunner {
  (hooks: {
    onJob: (job: Job) => void;
    onProgress: (progress: { boards_read: number; slice_total: number; jobs: number }) => void;
    /**
     * Something the caller should know now rather than at the end.
     *
     * Optional so a test runner can ignore it; always supplied by the store.
     */
    onWarning?: (warning: string) => void;
    /**
     * A leg reporting on itself, so a run of five legs is not described by the
     * catalog's board count alone. Optional so a test runner can ignore it;
     * always supplied by the store.
     */
    onLeg?: (leg: string, label: string, update: LegUpdate) => void;
    signal?: AbortSignal;
  }): Promise<{ boards_read: number; slice_total: number; throttled?: Record<string, number> }>;
}

export interface SweepHandle {
  id: string;
  status: SweepStatus;
  rejection_reason?: string;
  active_sweeps?: string[];
}

export interface SweepView {
  id: string;
  status: SweepStatus;
  jobs: Job[];
  error?: string;
  /**
   * What went wrong or went unread, as it happened.
   *
   * `error` is the sweep dying; these are the things it survived. A sweep whose
   * cross-company index leg failed still runs for an hour and still returns
   * jobs — it just returns the first one much later, and without this nothing
   * anywhere says why.
   */
  warnings: string[];
  next_cursor: number;
  meta: {
    roles: string[];
    boards_read: number;
    slice_total: number;
    found: number;
    elapsed_ms: number;
    exhaustive: boolean;
    /**
     * Postings a better copy arrived for after they were published.
     *
     * The improved copy is held in place, so the finished list and any later
     * poll carry it; a caller who already read the earlier copy keeps that one,
     * because republishing would hand them the same opening twice.
     */
    superseded: number;
    /** Arrivals that were the same posting and no better than what was held. */
    duplicates: number;
    /**
     * Each leg's own lifecycle: pending, running, complete, capped, failed or
     * skipped, with what it spent. "Complete" here means every enabled leg
     * reached a terminal state, not that everything findable was found — a run
     * of capped legs is complete and bounded, and the states say which.
     */
    legs: LegStatus[];
    /** Boards refused with HTTP 429, per platform. See CatalogSweepResult. */
    throttled?: Record<string, number>;
    filter_contract?: SweepFilterContract;
  };
}

export type SweepLookup =
  | { kind: "found"; view: SweepView }
  | { kind: "missing" }
  | { kind: "expired" };

/** @deprecated Import from inMemorySweepStore — re-exported for tests. */
export { MAX_RUNNING_SWEEPS } from "./inMemorySweepStore.js";

export function findEquivalentRunningSweep(input: CatalogSweepInput): SweepHandle | null {
  return getSweepStore().findEquivalentRunning(input);
}

export function startSweep(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
  return getSweepStore().start(input, run);
}

export function lookupSweep(id: string, opts: { since?: number } = {}): SweepLookup {
  return getSweepStore().lookup(id, opts);
}

export function getSweep(id: string, opts: { since?: number } = {}): SweepView | null {
  const found = lookupSweep(id, opts);
  return found.kind === "found" ? found.view : null;
}

export function listSweeps(): SweepView[] {
  return getSweepStore().list();
}

export function resetSweeps(): void {
  getSweepStore().reset();
}
