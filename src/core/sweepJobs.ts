import { randomUUID } from "node:crypto";
import { log } from "../log.js";
import type { Job } from "./types.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";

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
  abort: AbortController;
}

/** Sweeps are kept only while the process lives, newest first. */
const sweeps = new Map<string, SweepRecord>();
/** Enough to watch a few at once; a sweep is not a record worth accumulating. */
const MAX_SWEEPS = 8;
/** Hour-long crawls at concurrency 8 — cap distinct running sweeps, not history slots. */
export const MAX_RUNNING_SWEEPS = 2;

function countRunningSweeps(): number {
  let n = 0;
  for (const record of sweeps.values()) {
    if (record.status === "running") n++;
  }
  return n;
}

function runningSweepIds(): string[] {
  return [...sweeps.values()]
    .filter((r) => r.status === "running")
    .sort((a, b) => b.started_at - a.started_at)
    .map((r) => r.id);
}

function sweepInputKey(input: CatalogSweepInput): string {
  return JSON.stringify({
    roles: [...input.roles].sort(),
    sources: input.sources?.slice().sort() ?? null,
    country: input.country ?? null,
    industry: input.industry ?? null,
    freshness_hours: input.freshness_hours ?? null,
    exclude: input.exclude?.slice().sort() ?? null,
    remote: input.remote ?? null,
    role_breadth: input.role_breadth ?? null,
    exhaustive: input.exhaustive ?? false,
  });
}

function isExpired(record: SweepRecord, now = Date.now()): boolean {
  if (record.status === "running") return false;
  const end = record.finished_at ?? record.started_at;
  return now - end > SWEEP_TTL_MS;
}

function purgeExpired(now = Date.now()): void {
  for (const [id, record] of sweeps) {
    if (isExpired(record, now)) sweeps.delete(id);
  }
}

/** A running sweep with the same filters, so plan_search retries do not spawn another crawl. */
export function findEquivalentRunningSweep(input: CatalogSweepInput): SweepHandle | null {
  purgeExpired();
  const key = sweepInputKey(input);
  for (const record of sweeps.values()) {
    if (record.status === "running" && sweepInputKey(record.input) === key) {
      return { id: record.id, status: record.status };
    }
  }
  return null;
}

export interface SweepHandle {
  id: string;
  status: SweepStatus;
  rejection_reason?: string;
  active_sweeps?: string[];
}

export function startSweep(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
  purgeExpired();
  if (!input.roles.length) {
    return {
      id: "",
      status: "rejected",
      rejection_reason: "No roles were provided after trimming whitespace.",
    };
  }

  const existing = findEquivalentRunningSweep(input);
  if (existing) return existing;

  if (countRunningSweeps() >= MAX_RUNNING_SWEEPS) {
    const active = runningSweepIds();
    const reason =
      `${MAX_RUNNING_SWEEPS} catalog sweeps are already running (${active.join(", ")}). ` +
      "Poll sweep_results on one of those, or wait for a crawl to finish, before starting another.";
    log.warn("sweep rejected", { reason, active });
    return { id: "", status: "rejected", rejection_reason: reason, active_sweeps: active };
  }

  const abort = new AbortController();
  const record: SweepRecord = {
    id: randomUUID(),
    input,
    status: "running",
    jobs: [],
    seen: new Set<string>(),
    started_at: Date.now(),
    boards_read: 0,
    slice_total: 0,
    abort,
  };
  sweeps.set(record.id, record);

  // Drop finished sweeps first so running ones stay pollable. Evicting a running
  // sweep deletes its handle while the crawl keeps consuming network.
  while (sweeps.size > MAX_SWEEPS) {
    const finished = [...sweeps.values()]
      .filter((r) => r.status !== "running")
      .sort((a, b) => a.started_at - b.started_at);
    const oldest = finished[0];
    if (!oldest) break;
    sweeps.delete(oldest.id);
  }

  void run({
    signal: abort.signal,
    onJob: (job) => {
      if (abort.signal.aborted) return;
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
      if (abort.signal.aborted) {
        record.status = "cancelled";
      } else {
        record.status = "done";
        record.boards_read = meta.boards_read;
        record.slice_total = meta.slice_total;
      }
      record.finished_at = Date.now();
      log.info("sweep finished", { id: record.id, jobs: record.jobs.length, boards: meta.boards_read, status: record.status });
    })
    .catch((error) => {
      record.status = abort.signal.aborted ? "cancelled" : "failed";
      record.error = String(error);
      record.finished_at = Date.now();
      log.warn("sweep failed", { id: record.id, error: String(error), status: record.status });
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
    filter_contract?: SweepFilterContract;
  };
}

export type SweepLookup =
  | { kind: "found"; view: SweepView }
  | { kind: "missing" }
  | { kind: "expired" };

function toView(record: SweepRecord, opts: { since?: number } = {}): SweepView {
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
      filter_contract: record.input.filter_contract,
    },
  };
}

/**
 * What a sweep has found, optionally only what is new.
 *
 * `since` is the previous `next_cursor`, so a caller polling in a loop prints
 * each job exactly once.
 */
export function lookupSweep(id: string, opts: { since?: number } = {}): SweepLookup {
  purgeExpired();
  const record = sweeps.get(id);
  if (!record) return { kind: "missing" };
  if (isExpired(record)) {
    sweeps.delete(id);
    return { kind: "expired" };
  }
  return { kind: "found", view: toView(record, opts) };
}

export function getSweep(id: string, opts: { since?: number } = {}): SweepView | null {
  const found = lookupSweep(id, opts);
  return found.kind === "found" ? found.view : null;
}

/** Every sweep this process knows about, newest first. */
export function listSweeps(): SweepView[] {
  purgeExpired();
  return [...sweeps.values()]
    .sort((a, b) => b.started_at - a.started_at)
    .map((r) => toView(r))
    .filter(Boolean);
}

/** Test seam. */
export function resetSweeps(): void {
  sweeps.clear();
}
