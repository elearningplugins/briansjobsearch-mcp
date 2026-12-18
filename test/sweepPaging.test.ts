import test from "node:test";
import assert from "node:assert/strict";

import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import type { Job } from "../src/core/types.js";

// Staff review finding 8: a byte-capped page told the client both since: 20 and since: 2, and a large revision list was blamed on a small new job.

function job(n: number, extra: Partial<Job> = {}): Job {
  return {
    id: `j${n}`,
    title: `Role ${n}`,
    company: `Company ${n}`,
    location: "Remote",
    remote: true,
    posted_at: "2026-12-01T00:00:00.000Z",
    freshness_confidence: "high",
    source: "greenhouse",
    apply_url: `https://boards.greenhouse.io/c${n}/jobs/${n}`,
    snippet: "x".repeat(150),
    salary: null,
    ...extra,
  };
}

/** A sweep the test drives by hand: publish, revise, then finish. */
function manualSweep() {
  const store = new InMemorySweepStore();
  let api: { onJob: (job: Job) => void; onRevise?: (job: Job) => void } | undefined;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  const handle = store.start({ roles: ["Role"] } as never, async (ctx) => {
    api = ctx as never;
    await done;
    return { boards_read: 1, slice_total: 1 };
  });
  return { store, id: handle.id, api: () => api!, finish };
}

interface Page {
  jobs: Job[];
  cursors?: number[];
  next_cursor: number;
  revision?: number;
  revised?: Job[];
  revised_cursors?: number[];
  retired?: number[];
  next_step: string;
}

interface ClientState {
  since?: number;
  since_revision?: number;
  held: Map<number, Job>;
}

/** Polls like a client that follows the page's own instructions, merging into slot-keyed state. */
function poll(store: InMemorySweepStore, id: string, state: ClientState, max_bytes: number): Page {
  const found = store.lookup(id, { since: state.since, since_revision: state.since_revision });
  assert.equal(found.kind, "found");
  const view = (found as { view: Parameters<typeof sweepResultsStructured>[0] }).view;
  const result = sweepResultsStructured(view, {
    next_step: (cursor) => `Call again with since: ${cursor}.`,
    max_bytes,
  });
  assert.ok(!("isError" in result), result.content[0]?.text);
  const page = JSON.parse(result.content[0]!.text!) as Page;
  assert.equal(page.cursors?.length, page.jobs.length, "every job carries its slot");
  page.jobs.forEach((j, i) => state.held.set(page.cursors![i]!, j));
  page.revised?.forEach((j, i) => state.held.set(page.revised_cursors![i]!, j));
  for (const slot of page.retired ?? []) state.held.delete(slot);
  const sinces = [...page.next_step.matchAll(/since: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(
    sinces.every((s) => s === page.next_cursor),
    `one cursor in the text, the page's own: ${page.next_step}`,
  );
  state.since = page.next_cursor;
  if (page.revision !== undefined) state.since_revision = page.revision;
  return page;
}

test("a byte-capped page names only its own next cursor", async () => {
  const sweep = manualSweep();
  await new Promise((r) => setTimeout(r, 5));
  for (let n = 0; n < 20; n++) sweep.api().onJob(job(n));
  const state: ClientState = { held: new Map() };
  const page = poll(sweep.store, sweep.id, state, 4500);
  assert.ok(page.jobs.length < 20, "the cap cut the page");
  assert.equal(page.next_cursor, page.cursors!.at(-1)! + 1);
  sweep.finish();
});

test("repeated polling under a small cap, with a retired middle slot and revisions, rebuilds the final snapshot", async () => {
  const sweep = manualSweep();
  await new Promise((r) => setTimeout(r, 5));
  const state: ClientState = { since: 0, since_revision: 0, held: new Map() };
  // Slot 5 is a careers-page copy of a posting whose ATS record is slot 0, not yet known to be the same.
  const mirror = "https://company0.example/careers/qa";
  for (let n = 0; n < 12; n++)
    sweep.api().onJob(n === 5 ? job(5, { apply_url: mirror, source: "careers-pages" }) : job(n));
  poll(sweep.store, sweep.id, state, 3000);
  // Slot 0's label at slot 5's address proves the two were one posting, retiring slot 5.
  sweep.api().onJob(job(0, { apply_url: mirror, source: "careers-pages", snippet: "y".repeat(400) }));
  for (let n = 1; n < 12; n += 2) sweep.api().onRevise?.({ ...job(n), salary: `$${n}00,000` });
  for (let n = 12; n < 16; n++) sweep.api().onJob(job(n));
  sweep.finish();
  await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 40; i++) {
    const before = JSON.stringify([...state.held]);
    const page = poll(sweep.store, sweep.id, state, 3000);
    const quiet = !page.jobs.length && !page.revised?.length && !page.retired?.length;
    if (quiet && JSON.stringify([...state.held]) === before) break;
  }
  const final = sweep.store.lookup(sweep.id, { since: 0 });
  assert.equal(final.kind, "found");
  const snapshot = (final as { view: { jobs: Job[]; cursors: number[] } }).view;
  assert.ok(!snapshot.cursors.includes(5), "slot 5 was retired");
  assert.deepEqual(
    [...state.held].sort((a, b) => a[0] - b[0]),
    snapshot.cursors.map((c, i) => [c, snapshot.jobs[i]]),
  );
});

test("a page of revisions too large for the cap delivers some and holds the checkpoint at the last one delivered", async () => {
  const sweep = manualSweep();
  await new Promise((r) => setTimeout(r, 5));
  for (let n = 0; n < 10; n++) sweep.api().onJob(job(n));
  const state: ClientState = { since: 0, since_revision: 0, held: new Map() };
  for (let i = 0; i < 10 && (state.since ?? 0) < 10; i++) poll(sweep.store, sweep.id, state, 3000);
  for (let n = 0; n < 10; n++) sweep.api().onRevise?.({ ...job(n), salary: `$${n}00,000 ${"p".repeat(300)}` });
  sweep.api().onJob(job(10));
  const first = poll(sweep.store, sweep.id, state, 3000);
  assert.ok((first.revised?.length ?? 0) > 0, "some revisions arrive");
  assert.ok((first.revised?.length ?? 0) < 10, "not all of them fit");
  for (let i = 0; i < 20; i++) poll(sweep.store, sweep.id, state, 3000);
  for (let n = 0; n < 10; n++) assert.match(state.held.get(n)?.salary ?? "", new RegExp(`^\\$${n}00,000`));
  assert.ok(state.held.has(10), "the new job arrives too");
  sweep.finish();
});

// Review 0.4.7 finding 8: changes at revisions [1, 1, 2] were tried as three, then one, which snapped back to none; two, the first whole revision, was never tried.

test("a page carries the first whole revision group when every change will not fit", async () => {
  const { JobStream } = await import("../src/core/jobStream.js");
  const posted = new Date(Date.now() - 3_600_000).toISOString();
  const row: Job = {
    id: "100",
    company: "Acme",
    title: "QA Engineer",
    source: "greenhouse",
    location: "Austin",
    remote: false,
    apply_url: "https://job-boards.greenhouse.io/acme/jobs/100",
    posted_at: posted,
    freshness_confidence: "high",
    salary: null,
    snippet: "z".repeat(550),
  };
  const stream = new JobStream();
  stream.add({ ...row, source: "web", company: "Something Else" });
  stream.add({ ...row, source: "web", apply_url: "https://example.org/one" });
  stream.add({ ...row, company: "Beta", apply_url: "https://job-boards.greenhouse.io/acme/jobs/300" });
  stream.add(row);
  stream.revise({ ...stream.jobs[1]!, salary: "$100k" });
  const delta = stream.revisionsSince(3, 0);
  assert.deepEqual(
    [...delta.revised.map((r) => r.at), ...delta.retiredAt].sort(),
    [1, 1, 2],
    "the fixture reproduces the review's revisions",
  );
  const view = {
    id: "review",
    status: "done" as const,
    meta: {} as never,
    warnings: [],
    jobs: [],
    cursors: [],
    next_cursor: 3,
    revision: stream.revision,
    revised: delta.revised.map((r) => r.job),
    revised_cursors: delta.revised.map((r) => r.index),
    revised_at: delta.revised.map((r) => r.at),
    retired: delta.retired,
    retired_at: delta.retiredAt,
  };
  const page = sweepResultsStructured(view, { max_bytes: 1_700, next_step: "next" }) as {
    isError?: boolean;
    content: Array<{ text: string }>;
    structuredContent?: Record<string, unknown>;
  };
  assert.ok(!page.isError, page.content[0]!.text);
  const body = page.structuredContent as { revision?: number; revised?: Job[]; retired?: number[] };
  assert.equal(body.revision, 1, "the page stops at the end of revision 1");
  assert.equal((body.revised?.length ?? 0) + (body.retired?.length ?? 0), 2, "both revision-1 changes are carried");
});
