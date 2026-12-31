import test from "node:test";
import assert from "node:assert/strict";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { resetSweeps } from "../src/core/sweepJobs.js";
import { getSweepStore } from "../src/core/sweepStore.js";
import { createServer } from "../src/mcp/server.js";
import { sweepResultsStructured, sweepSummaryStructured } from "../src/mcp/sweepResultsResponse.js";
import { jsonByteSize } from "../src/mcp/toolResult.js";
import type { Job } from "../src/core/types.js";

// Issue #60: 1,938 sweep_results polls carried 79.95 MB, most of it job pages and metadata a progress check does not need.

function job(n: number, extra: Partial<Job> = {}): Job {
  return {
    id: `j${n}`,
    title: `Role ${n}`,
    company: `Company ${n}`,
    location: "Remote",
    remote: true,
    posted_at: n % 3 === 0 ? null : "2026-12-01T00:00:00.000Z",
    freshness_confidence: n % 3 === 0 ? "unknown" : "high",
    source: "greenhouse",
    apply_url: `https://boards.greenhouse.io/c${n}/jobs/${n}`,
    snippet: "x".repeat(150),
    salary: null,
    ...extra,
  } as Job;
}

type Api = {
  onJob: (job: Job) => void;
  onRevise?: (job: Job) => void;
  onWarning?: (w: string) => void;
  onProgress?: (p: { boards_read: number; slice_total: number; phase?: string }) => void;
};

/** A sweep the test drives by hand: publish, revise, then finish. */
function manualSweep(store = new InMemorySweepStore(), role = "Role") {
  let api: Api | undefined;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const handle = store.start({ roles: [role] } as never, async (ctx) => {
    api = ctx as never;
    await done;
    return { boards_read: 10, slice_total: 10 };
  });
  return { store, id: handle.id, api: () => api!, finish };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

interface Page {
  jobs: Job[];
  cursors?: number[];
  next_cursor: number;
  revision?: number;
  revised?: Job[];
  revised_cursors?: number[];
  retired?: number[];
  warnings: string[];
  summary?: {
    new_jobs: number;
    changes: number;
    revision: number;
    warnings: number;
    poll_after_seconds?: number;
  };
  meta: { found: number; undated?: number; boards_read: number; slice_total: number; filter_contract?: unknown };
  status: string;
}

interface ClientState {
  since?: number;
  since_revision?: number;
  held: Map<number, Job>;
}

function detailed(store: InMemorySweepStore, id: string, state: ClientState): Page {
  const found = store.lookup(id, { since: state.since, since_revision: state.since_revision });
  assert.equal(found.kind, "found");
  const view = (found as { view: Parameters<typeof sweepResultsStructured>[0] }).view;
  const result = sweepResultsStructured(view, { next_step: (cursor) => `Call again with since: ${cursor}.` });
  return JSON.parse(result.content[0]!.text!) as Page;
}

function summary(store: InMemorySweepStore, id: string | undefined, state: ClientState): Page {
  const found = store.summary(id, { since: state.since, since_revision: state.since_revision });
  assert.equal(found.kind, "found");
  const result = sweepSummaryStructured((found as { summary: Parameters<typeof sweepSummaryStructured>[0] }).summary, {
    since: state.since,
    since_revision: state.since_revision,
  });
  return JSON.parse(result.content[0]!.text!) as Page;
}

/** Merges a page the way a client that follows the cursors does. */
function apply(state: ClientState, page: Page): void {
  page.jobs.forEach((j, i) => state.held.set(page.cursors![i]!, j));
  page.revised?.forEach((j, i) => state.held.set(page.revised_cursors![i]!, j));
  for (const slot of page.retired ?? []) state.held.delete(slot);
  state.since = page.next_cursor;
  if (page.revision !== undefined) state.since_revision = page.revision;
}

test("a summary reports progress and counts without any job, and leaves the client's cursor where it was", async () => {
  const sweep = manualSweep();
  await tick();
  for (let n = 0; n < 9; n++) sweep.api().onJob(job(n));
  sweep.api().onProgress?.({ boards_read: 4, slice_total: 10, phase: "catalog" });
  const state: ClientState = { since: 3, since_revision: 0, held: new Map() };
  const page = summary(sweep.store, sweep.id, state);
  assert.equal(page.status, "running");
  assert.deepEqual(page.jobs, []);
  assert.equal(page.next_cursor, 3, "the cursor the client sent comes back unchanged");
  assert.equal(page.revision, 0, "so does the revision it holds");
  assert.equal(page.summary?.new_jobs, 6, "slots 3 to 8 are waiting");
  assert.equal(page.meta.found, 9);
  assert.equal(page.meta.undated, 3);
  assert.equal(page.meta.boards_read, 4);
  assert.ok((page.summary?.poll_after_seconds ?? 0) > 0, "a running sweep suggests when to look again");
  sweep.finish();
});

test("a summary with no cursor counts everything as new and hands back cursor 0", async () => {
  const sweep = manualSweep();
  await tick();
  for (let n = 0; n < 4; n++) sweep.api().onJob(job(n));
  const page = summary(sweep.store, sweep.id, { held: new Map() });
  assert.equal(page.next_cursor, 0);
  assert.equal(page.revision, undefined, "no revision is claimed for a client that holds none");
  assert.equal(page.summary?.new_jobs, 4);
  sweep.finish();
});

test("a summary counts changes to jobs the client already holds, and reports the revision it saw separately", async () => {
  const sweep = manualSweep();
  await tick();
  for (let n = 0; n < 6; n++) sweep.api().onJob(job(n, { posted_at: "2026-12-01T00:00:00.000Z" }));
  const state: ClientState = { since: 0, since_revision: 0, held: new Map() };
  apply(state, detailed(sweep.store, sweep.id, state));
  sweep.api().onRevise?.({ ...job(1, { posted_at: "2026-12-01T00:00:00.000Z" }), salary: "$100,000" });
  sweep.api().onRevise?.({ ...job(3, { posted_at: "2026-12-01T00:00:00.000Z" }), salary: "$300,000" });
  const page = summary(sweep.store, sweep.id, state);
  assert.equal(page.summary?.changes, 2);
  assert.equal(page.summary?.new_jobs, 0);
  assert.equal(page.revision, state.since_revision, "the delivered revision is not advanced");
  assert.ok(page.summary!.revision > state.since_revision!, "the observed revision is its own field");
  sweep.finish();
});

test("summaries between detailed polls never cost the client a job, a revision or a retirement", async () => {
  const sweep = manualSweep();
  await tick();
  const state: ClientState = { since: 0, since_revision: 0, held: new Map() };
  const both = () => {
    // A client that stores whatever cursor it is handed, summary or not, must still end up whole.
    apply(state, summary(sweep.store, sweep.id, state));
    apply(state, detailed(sweep.store, sweep.id, state));
    apply(state, summary(sweep.store, sweep.id, state));
  };
  const mirror = "https://company0.example/careers/qa";
  for (let n = 0; n < 8; n++)
    sweep.api().onJob(n === 5 ? job(5, { apply_url: mirror, source: "careers-pages" as never }) : job(n));
  both();
  // Slot 0's label at slot 5's address proves the two were one posting, retiring slot 5.
  sweep.api().onJob(job(0, { apply_url: mirror, source: "careers-pages" as never, snippet: "y".repeat(300) }));
  apply(state, summary(sweep.store, sweep.id, state));
  for (let n = 1; n < 8; n += 2) sweep.api().onRevise?.({ ...job(n), salary: `$${n}00,000` });
  apply(state, summary(sweep.store, sweep.id, state));
  for (let n = 8; n < 12; n++) sweep.api().onJob(job(n));
  both();
  sweep.finish();
  await tick();
  both();
  const final = sweep.store.lookup(sweep.id, { since: 0 });
  assert.equal(final.kind, "found");
  const snapshot = (final as { view: { jobs: Job[]; cursors: number[] } }).view;
  assert.ok(!snapshot.cursors.includes(5), "slot 5 was retired");
  assert.deepEqual(
    [...state.held].sort((a, b) => a[0] - b[0]),
    snapshot.cursors.map((c, i) => [c, snapshot.jobs[i]]),
  );
  const last = summary(sweep.store, sweep.id, state);
  assert.equal(last.summary?.new_jobs, 0);
  assert.equal(last.summary?.changes, 0);
  assert.equal(last.summary?.poll_after_seconds, undefined, "a finished sweep needs no further poll");
});

test("a cancelled sweep's summary reports where it stopped", async () => {
  const sweep = manualSweep();
  await tick();
  for (let n = 0; n < 3; n++) sweep.api().onJob(job(n));
  sweep.api().onProgress?.({ boards_read: 2, slice_total: 10 });
  assert.equal(sweep.store.cancel(sweep.id), "cancelled");
  const page = summary(sweep.store, sweep.id, { held: new Map() });
  assert.equal(page.status, "cancelled");
  assert.equal(page.meta.found, 3);
  assert.equal(page.meta.boards_read, 2);
  assert.equal(page.summary?.poll_after_seconds, undefined);
  sweep.finish();
});

test("a summary leaves out warnings and the filter contract, counting the warnings instead", async () => {
  const store = new InMemorySweepStore();
  let api: Api | undefined;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const handle = store.start(
    { roles: ["Role"], filter_contract: { roles: ["Role"], note: "z".repeat(2000) } } as never,
    async (ctx) => {
      api = ctx as never;
      await done;
      return { boards_read: 1, slice_total: 1 };
    },
  );
  await tick();
  for (let n = 0; n < 80; n++) api!.onWarning?.(`board ${n} was rate limited and will be retried later`);
  for (let n = 0; n < 200; n++) api!.onJob(job(n));
  const page = summary(store, handle.id, { since: 0, held: new Map() });
  assert.deepEqual(page.warnings, []);
  assert.equal(page.summary?.warnings, 80);
  assert.equal(page.meta.filter_contract, undefined);
  const full = detailed(store, handle.id, { since: 0, held: new Map() });
  const small = jsonByteSize(page);
  assert.ok(small < 2_000, `a summary stays small: ${small} bytes`);
  assert.ok(small * 20 < jsonByteSize(full), "and a small fraction of the detailed page");
  finish();
});

test("with no id, the summary reads the most recent sweep without building every sweep's view", async () => {
  const store = new InMemorySweepStore();
  const first = manualSweep(store);
  await tick();
  await new Promise((r) => setTimeout(r, 2));
  const second = manualSweep(store, "Other role");
  await tick();
  second.api().onJob(job(1));
  store.list = () => {
    throw new Error("a summary must not list every sweep");
  };
  const page = summary(store, undefined, { held: new Map() });
  assert.equal(page.meta.found, 1);
  assert.equal((page as unknown as { id: string }).id, second.id);
  first.finish();
  second.finish();
});

test("a summary of an unknown sweep is reported as missing", () => {
  const store = new InMemorySweepStore();
  assert.equal(store.summary("nope").kind, "missing");
  assert.equal(store.summary(undefined).kind, "missing");
});

test("sweep_results with summary_only answers through the tool within its declared output schema", async () => {
  resetSweeps();
  let api: Api | undefined;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const handle = getSweepStore().start({ roles: ["Role"] } as never, async (ctx) => {
    api = ctx as never;
    await done;
    return { boards_read: 1, slice_total: 1 };
  });
  await tick();
  for (let n = 0; n < 5; n++) api!.onJob(job(n));
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    // Listing first arms the client's output validation, as a real host does.
    await client.listTools();
    const result = (await client.callTool({
      name: "sweep_results",
      arguments: { sweep_id: handle.id, since: 2, summary_only: true },
    })) as { isError?: boolean; structuredContent?: Page; content: Array<{ text?: string }> };
    assert.notEqual(result.isError, true, result.content[0]?.text);
    assert.equal(result.structuredContent?.summary?.new_jobs, 3);
    assert.equal(result.structuredContent?.next_cursor, 2);
    assert.deepEqual(result.structuredContent?.jobs, []);
    const latest = (await client.callTool({ name: "sweep_results", arguments: { summary_only: true } })) as {
      structuredContent?: Page;
    };
    assert.equal(latest.structuredContent?.meta.found, 5, "the most recent sweep when no id is given");
  } finally {
    finish();
    resetSweeps();
    await Promise.all([client.close(), server.close()]);
  }
});

test("with no id, the summary and the detailed read pick the same sweep when two started in the same millisecond", async (t) => {
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const store = new InMemorySweepStore();
  const first = manualSweep(store);
  const second = manualSweep(store, "Other role");
  await tick();
  second.api().onJob(job(1));
  const summarized = (store.summary(undefined) as { summary: { id: string } }).summary.id;
  assert.equal(summarized, store.list()[0]!.id, "the one the detailed read shows");
  assert.equal(summarized, second.id, "the later of the two");
  first.finish();
  second.finish();
});

test("a summary's guidance names the sweep, and sends the client to read pending changes, not only new jobs", () => {
  const meta = { found: 3, boards_read: 4, slice_total: 10, elapsed_ms: 1_000 };
  const base = { id: "sweep-abc", status: "running", revision: 7, warnings: 0, meta } as never;
  const changesOnly = sweepSummaryStructured({ ...(base as object), new_jobs: 0, changes: 2 } as never, {
    since: 3,
    since_revision: 5,
  });
  const text = (JSON.parse(changesOnly.content[0]!.text) as { next_step: string }).next_step;
  assert.match(text, /sweep_id: sweep-abc/);
  assert.match(text, /2 change\(s\)/);
  assert.match(text, /call sweep_results/);
  assert.doesNotMatch(text, /poll with summary_only again/, "changes waiting means read them now, not poll again");
  const quiet = sweepSummaryStructured({ ...(base as object), new_jobs: 0, changes: 0 } as never, {
    since: 3,
    since_revision: 7,
  });
  assert.match((JSON.parse(quiet.content[0]!.text) as { next_step: string }).next_step, /summary_only again/);
});
