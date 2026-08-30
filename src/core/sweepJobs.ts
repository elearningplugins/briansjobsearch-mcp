import type { Job } from "./types.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import { getSweepStore } from "./sweepStore.js";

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

/** Default 24h; sweeps expire from memory after this unless still running. */
export const SWEEP_TTL_MS = Number(process.env.BJS_SWEEP_TTL_MS ?? 24 * 60 * 60 * 1000);

export interface SweepRunner {
  (hooks: {
    onJob: (job: Job) => void;
    onProgress: (progress: { boards_read: number; slice_total: number; jobs: number }) => void;
    signal?: AbortSignal;
  }): Promise<{ boards_read: number; slice_total: number }>;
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
  next_cursor: number;
  meta: {
    roles: string[];
    boards_read: number;
    slice_total: number;
    found: number;
    elapsed_ms: number;
    exhaustive: boolean;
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
