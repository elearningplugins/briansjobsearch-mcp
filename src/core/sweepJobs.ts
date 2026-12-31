import type { Job } from "./types.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import type { SkippedBoard } from "./skippedBoards.js";
import { getSweepStore } from "./sweepStore.js";
import type { LegStatus, LegUpdate, LegState } from "./legStatus.js";

/** Long sweeps, started and then watched. */
export type SweepStatus = "running" | "done" | "failed" | "rejected" | "cancelled";

export type { LegStatus, LegUpdate, LegState };

// The store owns these so it does not have to import this module at runtime.
export { SWEEP_TTL_MS, MAX_SWEEP_VIEW_WARNINGS } from "./inMemorySweepStore.js";

export interface SweepRunner {
  (hooks: {
    onJob: (job: Job) => void;
    /** A job already handed to onJob changed in place, such as pay found by the final pass. */
    onRevise?: (job: Job) => void;
    onProgress: (progress: {
      boards_read: number;
      slice_total: number;
      jobs: number;
      phase?: string;
      throttled?: Record<string, number>;
    }) => void;
    /** Something the caller should know now rather than at the end. */
    onWarning?: (warning: string) => void;
    /** A leg reporting on itself, so a run of five legs is not described by the catalog's board count alone. */
    onLeg?: (leg: string, label: string, update: LegUpdate) => void;
    signal?: AbortSignal;
    /** Hands over a reader of the boards skipped so far, so a cancelled sweep can still list them. */
    onSkipped?: (read: () => SkippedBoard[]) => void;
  }): Promise<{
    boards_read: number;
    slice_total: number;
    throttled?: Record<string, number>;
    throttle_recovered?: Record<string, number>;
    boards_partial?: number;
    /** The boards with no full read, and why; kept for an export rather than sent with every poll. Absent when no list was made. */
    skipped_boards?: SkippedBoard[];
    /** The list covers only the boards reached before the catalog leg stopped. */
    skipped_boards_partial?: boolean;
  }>;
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
  /** What went wrong or went unread, as it happened. */
  warnings: string[];
  next_cursor: number;
  /** The slot each returned job occupies, so a truncated page resumes at a real position. */
  cursors: number[];
  /** The stream's revision; pass it back as since_revision to receive only later changes. */
  revision?: number;
  /** Jobs below the cursor that changed after since_revision: replace the copy held at the matching revised_cursors slot. */
  revised?: Job[];
  revised_cursors?: number[];
  /** Slots below the cursor retired since since_revision, because a later record proved two rows were one posting: drop them. */
  retired?: number[];
  /** The revision of each revised entry; transport detail that lets a byte-capped page deliver changes oldest first. */
  revised_at?: number[];
  /** The revision of each retired slot, for the same reason. */
  retired_at?: number[];
  /** The boards an ended sweep had no full read of, for render_report to save; empty when none, absent when no list was made, never sent in a poll. */
  skipped_boards?: SkippedBoard[];
  /** The list covers only the boards reached before the sweep was cancelled or its catalog leg stopped. */
  skipped_boards_partial?: boolean;
  meta: {
    roles: string[];
    boards_read: number;
    slice_total: number;
    /** What a running sweep is doing after every board was tried once, such as retrying refused boards; absent otherwise. */
    phase?: string;
    found: number;
    /** How many of those found have no known posting date. */
    undated?: number;
    elapsed_ms: number;
    exhaustive: boolean;
    /** Postings a better copy arrived for after they were published. */
    superseded: number;
    /** Arrivals that were the same posting and no better than what was held. */
    duplicates: number;
    /** Slots retired because a later record proved two published rows were one posting. */
    merged: number;
    /** Published slots that changed or were retired afterwards; nonzero means a client that polled early holds stale copies. */
    revised?: number;
    /** Each leg's own lifecycle: pending, running, complete, capped, failed or skipped, with what it spent. */
    legs: LegStatus[];
    /** Boards refused with HTTP 429, per platform. See CatalogSweepResult. */
    throttled?: Record<string, number>;
    /** Boards refused with HTTP 429 that answered when the sweep read them again, per platform. */
    throttle_recovered?: Record<string, number>;
    /** Boards that answered but were read only in part, so postings on them are missing. */
    boards_partial?: number;
    /** Boards with no full read (unreadable, read in part, or still refused); render_report saves them as a CSV. */
    boards_skipped?: number;
    filter_contract?: SweepFilterContract;
    /** The window the sweep kept postings from, in hours. */
    freshness_hours?: number;
  };
}

/** Where a poll resumes: `since` is a slot cursor, `since_revision` the revision the client last saw. */
export interface SweepLookupOptions {
  since?: number;
  since_revision?: number;
}

export type SweepLookup = { kind: "found"; view: SweepView } | { kind: "missing" } | { kind: "expired" };

/** A progress check: the sweep's state and counts, with no job, warning or skipped board materialised. */
export interface SweepSummary {
  id: string;
  status: SweepStatus;
  error?: string;
  /** Live jobs at or after the client's cursor, waiting for a detailed poll. */
  new_jobs: number;
  /** Changes to jobs below the cursor since the client's revision, waiting for a detailed poll; 0 when it sent no revision. */
  changes: number;
  /** The stream's revision now; observed only, never a checkpoint the client has received. */
  revision: number;
  /** Warnings raised so far, kept or not. */
  warnings: number;
  /** The view's meta without the filter contract, which a detailed poll carries. */
  meta: Omit<SweepView["meta"], "filter_contract">;
}

export type SweepSummaryLookup = { kind: "found"; summary: SweepSummary } | { kind: "missing" } | { kind: "expired" };

/** @deprecated Import from inMemorySweepStore — re-exported for tests. */
export { MAX_RUNNING_SWEEPS } from "./inMemorySweepStore.js";

export function findEquivalentRunningSweep(input: CatalogSweepInput): SweepHandle | null {
  return getSweepStore().findEquivalentRunning(input);
}

export function startSweep(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
  return getSweepStore().start(input, run);
}

export function lookupSweep(id: string, opts: SweepLookupOptions = {}): SweepLookup {
  return getSweepStore().lookup(id, opts);
}

export function getSweep(id: string, opts: SweepLookupOptions = {}): SweepView | null {
  const found = lookupSweep(id, opts);
  return found.kind === "found" ? found.view : null;
}

/** The named sweep's summary, or the most recent sweep's when no id is given. */
export function summarizeSweep(id: string | undefined, opts: SweepLookupOptions = {}): SweepSummaryLookup {
  return getSweepStore().summary(id, opts);
}

export function listSweeps(): SweepView[] {
  return getSweepStore().list();
}

export function cancelSweep(id: string): "cancelled" | "not_running" | "missing" {
  return getSweepStore().cancel(id);
}

export function resetSweeps(): void {
  getSweepStore().reset();
}
