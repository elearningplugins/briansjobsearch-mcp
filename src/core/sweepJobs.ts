import { randomUUID } from "node:crypto";
import { log } from "../log.js";
import type { Job } from "./types.js";
import type { CatalogSweepInput } from "./catalogSweep.js";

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
export type SweepStatus = "running" | "done" | "failed";

export interface SweepRunner {
  (hooks: {
    onJob: (job: Job) => void;
    onProgress: (progress: { boards_read: number; slice_total: number; jobs: number }) => void;
  }): Promise<{ boards_read: number; slice_total: number }>;
}

interface SweepRecord {
  id: string;
  seen: Set<string>;
  input: CatalogSweepInput;
  status: SweepStatus;
  jobs: Job[];
  error?: string;
  started_at: number;
  finished_at?: number;
  boards_read: number;
  slice_total: number;
}

/** Sweeps are kept only while the process lives, newest first. */
const sweeps = new Map<string, SweepRecord>();
/** Enough to watch a few at once; a sweep is not a record worth accumulating. */
const MAX_SWEEPS = 8;

export interface SweepHandle {
  id: string;
  status: SweepStatus;
}

export function startSweep(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
  const record: SweepRecord = {
    id: randomUUID().slice(0, 8),
    input,
    status: "running",
    jobs: [],
    seen: new Set<string>(),
    started_at: Date.now(),
    boards_read: 0,
    slice_total: 0,
  };
  sweeps.set(record.id, record);

  // Oldest first out, so a long session cannot accumulate finished sweeps.
  while (sweeps.size > MAX_SWEEPS) {
    const oldest = [...sweeps.values()].sort((a, b) => a.started_at - b.started_at)[0];
    if (!oldest) break;
    sweeps.delete(oldest.id);
  }

  void run({
    onJob: (job) => {
      // A deep sweep asks the cross-company indexes first and then reads the
      // catalog, which includes the platforms those indexes cover — so the
      // same posting arrives twice. A caller polling for what is new must not
      // be shown it twice.
      const key = job.id || job.apply_url;
      if (record.seen.has(key)) return;
      record.seen.add(key);
      record.jobs.push(job);
    },
    onProgress: ({ boards_read, slice_total }) => {
      record.boards_read = boards_read;
      record.slice_total = slice_total;
    },
  })
    .then((meta) => {
      record.status = "done";
      record.boards_read = meta.boards_read;
      record.slice_total = meta.slice_total;
      record.finished_at = Date.now();
      log.info("sweep finished", { id: record.id, jobs: record.jobs.length, boards: meta.boards_read });
    })
    .catch((error) => {
      // Whatever it found before it broke is still worth having.
      record.status = "failed";
      record.error = String(error);
      record.finished_at = Date.now();
      log.warn("sweep failed", { id: record.id, error: String(error) });
    });

  return { id: record.id, status: record.status };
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
  };
}

/**
 * What a sweep has found, optionally only what is new.
 *
 * `since` is the previous `next_cursor`, so a caller polling in a loop prints
 * each job exactly once.
 */
export function getSweep(id: string, opts: { since?: number } = {}): SweepView | null {
  const record = sweeps.get(id);
  if (!record) return null;
  const since = Math.max(0, opts.since ?? 0);
  return {
    id: record.id,
    status: record.status,
    jobs: record.jobs.slice(since),
    error: record.error,
    next_cursor: record.jobs.length,
    meta: {
      roles: record.input.roles,
      boards_read: record.boards_read,
      slice_total: record.slice_total,
      found: record.jobs.length,
      elapsed_ms: (record.finished_at ?? Date.now()) - record.started_at,
      exhaustive: Boolean(record.input.exhaustive),
    },
  };
}

/** Every sweep this process knows about, newest first. */
export function listSweeps(): SweepView[] {
  return [...sweeps.values()]
    .sort((a, b) => b.started_at - a.started_at)
    .map((r) => getSweep(r.id)!)
    .filter(Boolean);
}

/** Test seam. */
export function resetSweeps(): void {
  sweeps.clear();
}
