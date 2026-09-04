import { randomUUID } from "node:crypto";
import { log } from "../log.js";
import type { Job } from "./types.js";
import { JobStream } from "./jobStream.js";
import { LegTracker } from "./legStatus.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import type { SweepHandle, SweepLookup, SweepRunner, SweepStatus, SweepView } from "./sweepJobs.js";
import { MAX_SWEEP_VIEW_WARNINGS, SWEEP_TTL_MS } from "./sweepJobs.js";

interface SweepRecord {
  id: string;
  /**
   * Authority-aware, incremental. The exact `job.id || apply_url` set this
   * replaced published the same opening once per leg that found it.
   */
  stream: JobStream;
  input: CatalogSweepInput;
  status: SweepStatus;
  legs: LegTracker;
  error?: string;
  warnings: string[];
  /** Warnings raised past the cap, counted rather than kept. */
  warnings_dropped: number;
  started_at: number;
  finished_at?: number;
  boards_read: number;
  slice_total: number;
  throttled?: Record<string, number>;
  abort: AbortController;
}

const MAX_SWEEPS = 8;
export const MAX_RUNNING_SWEEPS = 2;

function countRunningSweeps(sweeps: Map<string, SweepRecord>): number {
  let n = 0;
  for (const record of sweeps.values()) {
    if (record.status === "running") n++;
  }
  return n;
}

function runningSweepIds(sweeps: Map<string, SweepRecord>): string[] {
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

function purgeExpired(sweeps: Map<string, SweepRecord>, now = Date.now()): void {
  for (const [id, record] of sweeps) {
    if (isExpired(record, now)) sweeps.delete(id);
  }
}

function toView(record: SweepRecord, opts: { since?: number } = {}): SweepView {
  const since = Math.max(0, opts.since ?? 0);
  return {
    id: record.id,
    status: record.status,
    jobs: record.stream.jobs.slice(since),
    error: record.error,
    warnings: record.warnings_dropped
      ? [...record.warnings, `… and ${record.warnings_dropped} more warning(s), not kept.`]
      : [...record.warnings],
    next_cursor: record.stream.jobs.length,
    meta: {
      roles: record.input.roles,
      boards_read: record.boards_read,
      slice_total: record.slice_total,
      found: record.stream.jobs.length,
      // Cross-leg duplicates, resolved rather than published. `superseded` is
      // the count of postings a better copy arrived for after publication —
      // the caller who already read the earlier one keeps it.
      legs: record.legs.list(),
      superseded: record.stream.superseded,
      duplicates: record.stream.duplicates,
      elapsed_ms: (record.finished_at ?? Date.now()) - record.started_at,
      exhaustive: Boolean(record.input.exhaustive),
      throttled: record.throttled,
      filter_contract: record.input.filter_contract,
    },
  };
}

/** Process-local sweep storage (stdio today; replaceable for Tier 2 hosted). */
export class InMemorySweepStore {
  private readonly sweeps = new Map<string, SweepRecord>();

  findEquivalentRunning(input: CatalogSweepInput): SweepHandle | null {
    purgeExpired(this.sweeps);
    const key = sweepInputKey(input);
    for (const record of this.sweeps.values()) {
      if (record.status === "running" && sweepInputKey(record.input) === key) {
        return { id: record.id, status: record.status };
      }
    }
    return null;
  }

  start(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
    purgeExpired(this.sweeps);
    if (!input.roles.length) {
      return {
        id: "",
        status: "rejected",
        rejection_reason: "No roles were provided after trimming whitespace.",
      };
    }

    const existing = this.findEquivalentRunning(input);
    if (existing) return existing;

    if (countRunningSweeps(this.sweeps) >= MAX_RUNNING_SWEEPS) {
      const active = runningSweepIds(this.sweeps);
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
      stream: new JobStream(),
      legs: new LegTracker(),
      warnings: [],
      warnings_dropped: 0,
      started_at: Date.now(),
      boards_read: 0,
      slice_total: 0,
      abort,
    };
    this.sweeps.set(record.id, record);

    while (this.sweeps.size > MAX_SWEEPS) {
      const finished = [...this.sweeps.values()]
        .filter((r) => r.status !== "running")
        .sort((a, b) => a.started_at - b.started_at);
      const oldest = finished[0];
      if (!oldest) break;
      this.sweeps.delete(oldest.id);
    }

    void run({
      signal: abort.signal,
      onJob: (job) => {
        if (abort.signal.aborted) return;
        // A "superseded" arrival replaces a worse copy in its existing slot, so
        // a caller polling with a cursor is never handed the same opening
        // twice; a caller who already read the earlier copy keeps it, and
        // meta.superseded says how often that happened.
        record.stream.add(job);
      },
      onProgress: ({ boards_read, slice_total }) => {
        record.boards_read = boards_read;
        record.slice_total = slice_total;
      },
      onLeg: (leg, label, update) => {
        if (abort.signal.aborted) return;
        record.legs.register(leg, label);
        record.legs.update(leg, update);
      },
      onWarning: (warning) => {
        if (abort.signal.aborted) return;
        // Capped rather than unbounded: an unreachable-board-heavy crawl raises
        // one of these per page, and 2,500 of them held for a day is a leak and
        // a payload nobody reads.
        if (record.warnings.length >= MAX_SWEEP_VIEW_WARNINGS) {
          record.warnings_dropped++;
          return;
        }
        record.warnings.push(warning);
      },
    })
      .then((meta) => {
        if (abort.signal.aborted) {
          record.status = "cancelled";
        } else {
          record.status = "done";
          record.boards_read = meta.boards_read;
          record.slice_total = meta.slice_total;
          record.throttled = meta.throttled;
        }
        record.finished_at = Date.now();
        log.info("sweep finished", { id: record.id, jobs: record.stream.jobs.length, boards: meta.boards_read, status: record.status });
      })
      .catch((error) => {
        record.status = abort.signal.aborted ? "cancelled" : "failed";
        record.error = String(error);
        record.finished_at = Date.now();
        log.warn("sweep failed", { id: record.id, error: String(error), status: record.status });
      });

    return { id: record.id, status: record.status };
  }

  lookup(id: string, opts: { since?: number } = {}): SweepLookup {
    purgeExpired(this.sweeps);
    const record = this.sweeps.get(id);
    if (!record) return { kind: "missing" };
    if (isExpired(record)) {
      this.sweeps.delete(id);
      return { kind: "expired" };
    }
    return { kind: "found", view: toView(record, opts) };
  }

  list(): SweepView[] {
    purgeExpired(this.sweeps);
    return [...this.sweeps.values()]
      .sort((a, b) => b.started_at - a.started_at)
      .map((r) => toView(r));
  }

  reset(): void {
    for (const record of this.sweeps.values()) record.abort.abort();
    this.sweeps.clear();
  }
}
