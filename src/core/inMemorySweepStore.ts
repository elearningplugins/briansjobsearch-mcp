import { randomUUID } from "node:crypto";
import { log } from "../log.js";
import { JobStream } from "./jobStream.js";
import { isTerminal, LegTracker } from "./legStatus.js";
import type { CatalogSweepInput } from "./catalogSweep.js";
import type { SkippedBoard } from "./skippedBoards.js";
import { queryRoles } from "./roleSynonyms.js";
import { allDefaultSources } from "./sources.js";
import type {
  SweepHandle,
  SweepLookup,
  SweepLookupOptions,
  SweepRunner,
  SweepStatus,
  SweepSummary,
  SweepSummaryLookup,
  SweepView,
} from "./sweepJobs.js";

/** Default 24h; sweeps expire from memory after this unless still running. */
export const SWEEP_TTL_MS = Number(process.env.BJS_SWEEP_TTL_MS ?? 24 * 60 * 60 * 1000);

/** Warnings kept per sweep. A crawl of 126,000 boards can raise thousands. */
export const MAX_SWEEP_VIEW_WARNINGS = 50;

interface SweepRecord {
  id: string;
  /** Authority-aware, incremental. */
  stream: JobStream;
  input: CatalogSweepInput;
  status: SweepStatus;
  legs: LegTracker;
  error?: string;
  warnings: string[];
  /** Warnings raised past the cap, counted rather than kept. */
  warnings_dropped: number;
  started_at: number;
  /** Start order within this store, which breaks a tie between sweeps started in the same millisecond. */
  seq: number;
  finished_at?: number;
  boards_read: number;
  slice_total: number;
  phase?: string;
  throttled?: Record<string, number>;
  throttle_recovered?: Record<string, number>;
  boards_partial?: number;
  skipped_boards?: SkippedBoard[];
  skipped_boards_partial?: boolean;
  /** Reads the boards skipped so far, so a cancelled or failed sweep keeps what it knew. */
  readSkipped?: () => SkippedBoard[];
  abort: AbortController;
}

/** Keeps the boards a sweep that stopped early had skipped, marked as covering only what it reached; a sweep that never started its list keeps none. */
function keepSkipped(record: SweepRecord): void {
  if (!record.readSkipped) return;
  record.skipped_boards = record.readSkipped();
  record.skipped_boards_partial = true;
  record.readSkipped = undefined;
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

/** Newest first, by start time and then start order, so every path that means "the most recent sweep" picks the same one. */
function newestFirst(a: SweepRecord, b: SweepRecord): number {
  return b.started_at - a.started_at || b.seq - a.seq;
}

let nextSeq = 0;

function runningSweepIds(sweeps: Map<string, SweepRecord>): string[] {
  return [...sweeps.values()]
    .filter((r) => r.status === "running")
    .sort(newestFirst)
    .map((r) => r.id);
}

/** What a sweep will actually do, with every default filled in and every spelling folded, so two requests for one search share one sweep. */
function sweepInputKey(input: CatalogSweepInput): string {
  const fold = (value?: string) => value?.trim().toLowerCase() || null;
  const folded = (values?: string[]) => [...new Set((values ?? []).map(fold).filter(Boolean))].sort();
  return JSON.stringify({
    roles: folded(input.roles),
    // The titles it sends out, since two sweeps can match the same widened list while querying different ones.
    queried: folded(queryRoles(input.roles, input.asked_roles ?? input.roles)),
    // The titles written, since capped boards read postings for those first.
    asked: folded(input.asked_roles ?? input.roles),
    sources: allDefaultSources(input.sources) ? null : folded(input.sources),
    location: fold(input.location),
    country: fold(input.country),
    industry: fold(input.industry),
    freshness_hours: input.freshness_hours ?? 24,
    exclude: folded(input.exclude),
    remote: input.remote ?? null,
    role_breadth: input.role_breadth ?? "broad",
    widen_roles: input.widen_roles ?? false,
    exhaustive: input.exhaustive ?? false,
    // Resolved to its default, as the slice does, so an omitted flag reuses an explicit true and never a strict sweep.
    include_unclassified: input.include_unclassified ?? true,
  });
}

function isExpired(record: SweepRecord, now = Date.now()): boolean {
  if (record.status === "running") return false;
  const end = record.finished_at ?? record.started_at;
  return now - end > SWEEP_TTL_MS;
}

/** Expired sweep ids remembered after their records go, so a late poll hears "expired" rather than "unknown". */
const RECENTLY_EXPIRED_MAX = 1_000;

function purgeExpired(sweeps: Map<string, SweepRecord>, expired?: Set<string>, now = Date.now()): void {
  for (const [id, record] of sweeps) {
    if (!isExpired(record, now)) continue;
    sweeps.delete(id);
    if (!expired) continue;
    expired.add(id);
    // Oldest first out, so the memory stays bounded however long the server runs.
    if (expired.size > RECENTLY_EXPIRED_MAX) expired.delete(expired.values().next().value!);
  }
}

/** The meta a view and a summary share, everything but the filter contract. */
function metaOf(record: SweepRecord): SweepSummary["meta"] {
  const { found, undated } = record.stream.counts();
  return {
    roles: record.input.roles,
    ...(record.input.freshness_hours ? { freshness_hours: record.input.freshness_hours } : {}),
    boards_read: record.boards_read,
    slice_total: record.slice_total,
    ...(record.status === "running" && record.phase ? { phase: record.phase } : {}),
    found,
    undated,
    legs: record.legs.list(),
    // Cross-leg duplicates, resolved rather than published.
    superseded: record.stream.superseded,
    duplicates: record.stream.duplicates,
    merged: record.stream.merged,
    revised: record.stream.revisedCount,
    elapsed_ms: (record.finished_at ?? Date.now()) - record.started_at,
    exhaustive: Boolean(record.input.exhaustive),
    throttled: record.throttled,
    throttle_recovered: record.throttle_recovered,
    ...(record.boards_partial ? { boards_partial: record.boards_partial } : {}),
    ...(record.skipped_boards?.length ? { boards_skipped: record.skipped_boards.length } : {}),
  };
}

function toSummary(record: SweepRecord, opts: SweepLookupOptions = {}): SweepSummary {
  const since = Math.max(0, opts.since ?? 0);
  return {
    id: record.id,
    status: record.status,
    ...(record.error ? { error: record.error } : {}),
    new_jobs: record.stream.countSince(since),
    changes: opts.since_revision === undefined ? 0 : record.stream.countChangesSince(since, opts.since_revision),
    revision: record.stream.revision,
    warnings: record.warnings.length + record.warnings_dropped,
    meta: metaOf(record),
  };
}

function toView(record: SweepRecord, opts: SweepLookupOptions = {}): SweepView {
  const since = Math.max(0, opts.since ?? 0);
  const entries = record.stream.entriesSince(since);
  // Only a client that says which revision it holds gets deltas; one that does not is told to re-read from zero when anything it may hold has changed.
  const delta = opts.since_revision === undefined ? null : record.stream.revisionsSince(since, opts.since_revision);
  return {
    id: record.id,
    status: record.status,
    jobs: entries.map((entry) => entry.job),
    cursors: entries.map((entry) => entry.index),
    revision: record.stream.revision,
    ...(delta?.revised.length
      ? {
          revised: delta.revised.map((r) => r.job),
          revised_cursors: delta.revised.map((r) => r.index),
          revised_at: delta.revised.map((r) => r.at),
        }
      : {}),
    ...(delta?.retired.length ? { retired: delta.retired, retired_at: delta.retiredAt } : {}),
    error: record.error,
    warnings: record.warnings_dropped
      ? [...record.warnings, `… and ${record.warnings_dropped} more warning(s), not kept.`]
      : [...record.warnings],
    next_cursor: record.stream.length,
    ...(record.skipped_boards ? { skipped_boards: record.skipped_boards } : {}),
    ...(record.skipped_boards_partial ? { skipped_boards_partial: true } : {}),
    meta: { ...metaOf(record), filter_contract: record.input.filter_contract },
  };
}

/** How often new sweeps may start, whichever tool starts them. */
export interface SweepAdmission {
  /** New sweeps allowed back to back. Default 3, or BJS_SWEEP_START_BURST. */
  startBurst?: number;
  /** One more start is allowed after each interval. Default 60s. */
  startRefillMs?: number;
}

function envBurst(): number {
  const raw = Number(process.env.BJS_SWEEP_START_BURST);
  return Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : 3;
}

/** Process-local sweep storage (stdio today; replaceable for Tier 2 hosted). */
export class InMemorySweepStore {
  private readonly sweeps = new Map<string, SweepRecord>();
  private readonly expiredIds = new Set<string>();
  private readonly startBurst: number;
  private readonly startRefillMs: number;
  private startTokens: number;
  private startTokensAt = Date.now();

  constructor(admission: SweepAdmission = {}) {
    this.startBurst = admission.startBurst ?? envBurst();
    this.startRefillMs = admission.startRefillMs ?? 60_000;
    this.startTokens = this.startBurst;
  }

  /** Spends one start from the shared bucket; plan_search, deep_sweep and find_jobs all start sweeps here, so one rule covers them all. */
  private admitStart(): boolean {
    const now = Date.now();
    const refilled = Math.floor((now - this.startTokensAt) / this.startRefillMs);
    if (refilled > 0) {
      this.startTokens = Math.min(this.startBurst, this.startTokens + refilled);
      this.startTokensAt += refilled * this.startRefillMs;
    }
    if (this.startTokens >= this.startBurst) this.startTokensAt = now;
    if (this.startTokens < 1) return false;
    this.startTokens--;
    return true;
  }

  findEquivalentRunning(input: CatalogSweepInput): SweepHandle | null {
    purgeExpired(this.sweeps, this.expiredIds);
    const key = sweepInputKey(input);
    for (const record of this.sweeps.values()) {
      if (record.status === "running" && sweepInputKey(record.input) === key) {
        return { id: record.id, status: record.status };
      }
    }
    return null;
  }

  start(input: CatalogSweepInput, run: SweepRunner): SweepHandle {
    purgeExpired(this.sweeps, this.expiredIds);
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

    if (!this.admitStart()) {
      const active = runningSweepIds(this.sweeps);
      const reason =
        `${this.startBurst} sweeps were started recently; wait a minute before starting another. ` +
        (active.length
          ? `Poll sweep_results on ${active.join(", ")} meanwhile.`
          : "The sweeps already finished can still be read with sweep_results.");
      log.warn("sweep start refused", { reason });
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
      seq: nextSeq++,
      boards_read: 0,
      slice_total: 0,
      abort,
    };
    this.sweeps.set(record.id, record);

    while (this.sweeps.size > MAX_SWEEPS) {
      const finished = [...this.sweeps.values()]
        .filter((r) => r.status !== "running")
        .sort((a, b) => newestFirst(b, a));
      const oldest = finished[0];
      if (!oldest) break;
      this.sweeps.delete(oldest.id);
    }

    void run({
      signal: abort.signal,
      onJob: (job) => {
        if (abort.signal.aborted) return;
        // A superseded arrival replaces a worse copy in place, so a cursor never yields the same opening twice.
        record.stream.add(job);
      },
      onRevise: (job) => {
        if (abort.signal.aborted) return;
        record.stream.revise(job);
      },
      onProgress: ({ boards_read, slice_total, phase, throttled }) => {
        // Frozen at cancellation, so two polls after cancel_sweep agree.
        if (abort.signal.aborted) return;
        record.boards_read = boards_read;
        record.slice_total = slice_total;
        record.phase = phase;
        if (throttled) record.throttled = throttled;
      },
      onLeg: (leg, label, update) => {
        if (abort.signal.aborted) return;
        record.legs.register(leg, label);
        record.legs.update(leg, update);
      },
      onSkipped: (read) => {
        record.readSkipped = read;
      },
      onWarning: (warning) => {
        if (abort.signal.aborted) return;
        // Capped rather than unbounded: an unreachable-board-heavy crawl raises one of these per page, and 2,500 of them held for a day is a leak and a payload nobody reads.
        if (record.warnings.length >= MAX_SWEEP_VIEW_WARNINGS) {
          record.warnings_dropped++;
          return;
        }
        record.warnings.push(warning);
      },
    })
      .then((meta) => {
        // The reader holds the sweep's working state; once the run settles the list it reads is kept or no longer wanted.
        record.readSkipped = undefined;
        // cancel() already published the final state; workers settling afterwards change nothing.
        if (abort.signal.aborted) {
          record.status = "cancelled";
          return;
        } else {
          record.status = "done";
          record.boards_read = meta.boards_read;
          record.slice_total = meta.slice_total;
          record.throttled = meta.throttled;
          record.throttle_recovered = meta.throttle_recovered;
          record.boards_partial = meta.boards_partial;
          record.skipped_boards = meta.skipped_boards;
          record.skipped_boards_partial = meta.skipped_boards_partial;
        }
        record.finished_at = Date.now();
        log.info("sweep finished", {
          id: record.id,
          jobs: record.stream.jobs.length,
          boards: meta.boards_read,
          status: record.status,
        });
      })
      .catch((error) => {
        if (abort.signal.aborted) {
          record.status = "cancelled";
          record.readSkipped = undefined;
          return;
        }
        record.status = "failed";
        record.error = String(error);
        keepSkipped(record);
        record.finished_at = Date.now();
        log.warn("sweep failed", { id: record.id, error: String(error), status: record.status });
      });

    return { id: record.id, status: record.status };
  }

  lookup(id: string, opts: SweepLookupOptions = {}): SweepLookup {
    purgeExpired(this.sweeps, this.expiredIds);
    const record = this.sweeps.get(id);
    if (!record) return this.expiredIds.has(id) ? { kind: "expired" } : { kind: "missing" };
    return { kind: "found", view: toView(record, opts) };
  }

  summary(id: string | undefined, opts: SweepLookupOptions = {}): SweepSummaryLookup {
    purgeExpired(this.sweeps, this.expiredIds);
    let record: SweepRecord | undefined;
    if (id) record = this.sweeps.get(id);
    // The most recent by start, found directly rather than by building every sweep's view.
    else for (const r of this.sweeps.values()) if (!record || newestFirst(r, record) < 0) record = r;
    if (!record) return id && this.expiredIds.has(id) ? { kind: "expired" } : { kind: "missing" };
    return { kind: "found", summary: toSummary(record, opts) };
  }

  list(): SweepView[] {
    purgeExpired(this.sweeps, this.expiredIds);
    return [...this.sweeps.values()].sort(newestFirst).map((r) => toView(r));
  }

  cancel(id: string): "cancelled" | "not_running" | "missing" {
    const record = this.sweeps.get(id);
    if (!record) return "missing";
    if (record.status !== "running") return "not_running";
    record.abort.abort();
    keepSkipped(record);
    // Marked now rather than when the runner next checks, so a poll straight after the call already says so.
    record.status = "cancelled";
    // Legs still under way end here, as capped, so no leg of a cancelled sweep reads as running.
    for (const leg of record.legs.list()) {
      if (!isTerminal(leg.state))
        record.legs.update(leg.leg, { state: "capped", detail: "cancelled before it finished" });
    }
    record.finished_at = Date.now();
    return "cancelled";
  }

  reset(): void {
    for (const record of this.sweeps.values()) record.abort.abort();
    this.sweeps.clear();
    this.startTokens = this.startBurst;
    this.startTokensAt = Date.now();
  }
}
