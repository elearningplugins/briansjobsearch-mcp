import type { CatalogSweepInput } from "./catalogSweep.js";
import type { Job } from "./types.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";
import { InMemorySweepStore } from "./inMemorySweepStore.js";
import type {
  SweepHandle,
  SweepLookup,
  SweepLookupOptions,
  SweepRunner,
  SweepStatus,
  SweepSummaryLookup,
  SweepView,
} from "./sweepJobs.js";

/**
 * Persistence boundary for long-running catalog sweeps.
 *
 * Stdio uses the in-memory implementation. A hosted Tier 2 deployment should
 * provide a Redis/Postgres-backed store with tenant-scoped keys.
 */
export interface SweepStore {
  findEquivalentRunning(input: CatalogSweepInput): SweepHandle | null;
  start(input: CatalogSweepInput, run: SweepRunner): SweepHandle;
  lookup(id: string, opts?: SweepLookupOptions): SweepLookup;
  /** A progress check on the named sweep, or the most recent one, that builds no job list. */
  summary(id: string | undefined, opts?: SweepLookupOptions): SweepSummaryLookup;
  list(): SweepView[];
  /** Stops one running sweep; what it found so far stays readable. */
  cancel(id: string): "cancelled" | "not_running" | "missing";
  reset(): void;
}

/** Snapshot of a sweep record for remote stores (Tier 2). */
export interface PersistedSweepRecord {
  id: string;
  tenant_id?: string;
  input: CatalogSweepInput;
  status: SweepStatus;
  jobs: Job[];
  error?: string;
  started_at: number;
  finished_at?: number;
  boards_read: number;
  slice_total: number;
  filter_contract?: SweepFilterContract;
}

let defaultStore: SweepStore = new InMemorySweepStore();

/** Active sweep store (stdio: in-memory; Tier 2: inject Redis/Postgres). */
export function getSweepStore(): SweepStore {
  return defaultStore;
}

/** Replace the default store (tests, hosted worker bootstrap). */
export function setSweepStore(store: SweepStore): void {
  defaultStore = store;
}

export function createInMemorySweepStore(): SweepStore {
  return new InMemorySweepStore();
}
