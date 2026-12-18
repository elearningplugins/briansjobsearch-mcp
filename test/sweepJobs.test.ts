import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_SWEEP_VIEW_WARNINGS,
  findEquivalentRunningSweep,
  getSweep,
  listSweeps,
  resetSweeps,
  startSweep,
} from "../src/core/sweepJobs.js";
import type { Job } from "../src/core/types.js";

function job(company: string): Job {
  return {
    id: company,
    title: "QA Engineer",
    company,
    location: "",
    remote: false,
    posted_at: "2026-08-26T00:00:00.000Z",
    freshness_confidence: "high",
    source: "ashby",
    apply_url: `https://jobs.ashbyhq.com/${company}/1`,
    snippet: "",
    salary: null,
  };
}

test("reset aborts running sweeps before forgetting them", async () => {
  resetSweeps();
  let aborted = false;
  startSweep({ roles: ["QA"] }, async ({ signal }) => {
    assert.ok(signal);
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
          resolve();
        },
        { once: true },
      );
    });
    return { boards_read: 0, slice_total: 1 };
  });

  resetSweeps();
  assert.equal(aborted, true);
  assert.deepEqual(listSweeps(), []);
});

test("a sweep starts and answers immediately, rather than blocking for an hour", async () => {
  resetSweeps();
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    onJob(job("acme"));
    await blocked;
    onJob(job("beta"));
    return { boards_read: 100, slice_total: 100 };
  });

  // The call returned while the sweep is still running.
  assert.equal(handle.status, "running");
  assert.ok(handle.id);

  // What it has found so far is readable straight away.
  await new Promise((r) => setTimeout(r, 5));
  const early = getSweep(handle.id)!;
  assert.deepEqual(
    early.jobs.map((j) => j.company),
    ["acme"],
  );
  assert.equal(early.status, "running");

  release();
  await new Promise((r) => setTimeout(r, 5));
  const done = getSweep(handle.id)!;
  assert.equal(done.status, "done");
  assert.deepEqual(
    done.jobs.map((j) => j.company),
    ["acme", "beta"],
  );
  assert.equal(done.meta.boards_read, 100);
});

test("only the jobs a caller has not seen are handed back", async () => {
  // The point is a caller polling every few seconds and printing what is new.
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    onJob(job("one"));
    onJob(job("two"));
    return { boards_read: 1, slice_total: 1 };
  });
  await new Promise((r) => setTimeout(r, 5));

  const first = getSweep(handle.id, { since: 0 })!;
  assert.deepEqual(
    first.jobs.map((j) => j.company),
    ["one", "two"],
  );
  assert.equal(first.next_cursor, 2);

  const second = getSweep(handle.id, { since: first.next_cursor })!;
  assert.deepEqual(second.jobs, [], "nothing new since the last look");
  assert.equal(second.next_cursor, 2);
});

test("a sweep that throws is reported as failed, with what it had found", async () => {
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    onJob(job("found-before-the-failure"));
    throw new Error("network went away");
  });
  await new Promise((r) => setTimeout(r, 5));
  const state = getSweep(handle.id)!;
  assert.equal(state.status, "failed");
  assert.equal(state.jobs.length, 1);
  assert.match(state.error ?? "", /network went away/);
});

test("progress is readable while the sweep runs, so a caller can say how far in it is", async () => {
  resetSweeps();
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const handle = startSweep({ roles: ["QA"] }, async ({ onProgress }) => {
    onProgress({ boards_read: 2_000, slice_total: 126_436, jobs: 0 });
    await blocked;
    return { boards_read: 126_436, slice_total: 126_436 };
  });
  await new Promise((r) => setTimeout(r, 5));
  const running = getSweep(handle.id)!;
  assert.equal(running.meta.boards_read, 2_000);
  assert.equal(running.meta.slice_total, 126_436);
  release();
});

test("sweeps are listed newest first, so the last one started is easy to find", async () => {
  resetSweeps();
  const first = startSweep({ roles: ["QA"] }, async () => ({ boards_read: 0, slice_total: 0 }));
  await new Promise((r) => setTimeout(r, 2));
  const second = startSweep({ roles: ["SDET"] }, async () => ({ boards_read: 0, slice_total: 0 }));
  const listed = listSweeps();
  assert.equal(listed[0]!.id, second.id);
  assert.equal(listed[1]!.id, first.id);
});

test("asking after a sweep that never existed says so rather than throwing", () => {
  resetSweeps();
  assert.equal(getSweep("no-such-sweep"), null);
});

test("the same posting found by two legs of a sweep is shown once", async () => {
  // A deep sweep asks the cross-company indexes first and then reads the
  // catalog — which includes the very platforms those indexes cover. Without
  // this, every SmartRecruiters match arrives twice and the user sees double.
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    onJob(job("acme"));
    onJob(job("acme"));
    onJob(job("beta"));
    return { boards_read: 1, slice_total: 1 };
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(
    getSweep(handle.id)!.jobs.map((j) => j.company),
    ["acme", "beta"],
  );
});

test("a duplicate never advances the cursor, so a poller is not shown a gap", async () => {
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    onJob(job("one"));
    onJob(job("one"));
    return { boards_read: 1, slice_total: 1 };
  });
  await new Promise((r) => setTimeout(r, 5));
  const view = getSweep(handle.id, { since: 0 })!;
  assert.equal(view.jobs.length, 1);
  assert.equal(view.next_cursor, 1);
});

test("an equivalent running sweep is reused instead of starting another crawl", async () => {
  resetSweeps();
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const input = { roles: ["QA Engineer"], freshness_hours: 168, exhaustive: true };
  const first = startSweep(input, async () => {
    await blocked;
    return { boards_read: 0, slice_total: 0 };
  });
  const reused = findEquivalentRunningSweep(input);
  assert.equal(reused?.id, first.id);
  const second = startSweep(input, async () => ({ boards_read: 0, slice_total: 0 }));
  assert.equal(second.id, first.id);
  release();
});

test("a sweep with no real roles is rejected instead of crawling the whole catalog", () => {
  resetSweeps();
  const handle = startSweep({ roles: [] }, async () => ({ boards_read: 0, slice_total: 0 }));
  assert.equal(handle.status, "rejected");
  assert.match(handle.rejection_reason ?? "", /no roles/i);
});

test("a third distinct running sweep is rejected at the concurrency cap", async () => {
  resetSweeps();
  let release1: () => void = () => {};
  let release2: () => void = () => {};
  const blocked1 = new Promise<void>((resolve) => (release1 = resolve));
  const blocked2 = new Promise<void>((resolve) => (release2 = resolve));
  const first = startSweep({ roles: ["QA"] }, async () => {
    await blocked1;
    return { boards_read: 0, slice_total: 0 };
  });
  await new Promise((r) => setTimeout(r, 2));
  const second = startSweep({ roles: ["SDET"] }, async () => {
    await blocked2;
    return { boards_read: 0, slice_total: 0 };
  });
  const third = startSweep({ roles: ["PM"] }, async () => ({ boards_read: 0, slice_total: 0 }));
  assert.equal(third.status, "rejected");
  assert.match(third.rejection_reason ?? "", /already running/i);
  assert.deepEqual(third.active_sweeps, [second.id, first.id]);
  release1();
  release2();
});

test("a warning raised mid-sweep is readable while the sweep is still running", async () => {
  // `error` is the sweep dying; a warning is what it survived. The one that
  // matters most — the fast cross-company leg failed, so this will be slow —
  // is worth nothing if it only arrives with the result an hour later.
  resetSweeps();
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const handle = startSweep({ roles: ["QA"] }, async ({ onWarning }) => {
    onWarning?.("the cross-company index leg failed");
    await blocked;
    return { boards_read: 1, slice_total: 1 };
  });

  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(getSweep(handle.id)!.warnings, ["the cross-company index leg failed"]);
  assert.equal(getSweep(handle.id)!.status, "running");

  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(getSweep(handle.id)!.warnings, ["the cross-company index leg failed"]);
});

test("warnings do not grow without bound over a crawl of thousands of pages", async () => {
  // A sweep of the whole catalog is 2,500 pages and most of them have something
  // to say about an unreachable board. Holding all of them for a day is a leak,
  // and returning them is a payload nobody reads.
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async ({ onWarning }) => {
    for (let i = 0; i < MAX_SWEEP_VIEW_WARNINGS + 25; i++) onWarning?.(`board ${i} could not be read`);
    return { boards_read: 1, slice_total: 1 };
  });
  await new Promise((r) => setTimeout(r, 5));
  const view = getSweep(handle.id)!;
  assert.equal(view.warnings.length, MAX_SWEEP_VIEW_WARNINGS + 1, "the cap, plus one line saying what was dropped");
  assert.match(view.warnings.at(-1)!, /25 more warning\(s\), not kept/);
});

test("a sweep that was throttled says so in its meta, not only in prose", async () => {
  // So a caller can decide programmatically that "we read Workable" is really
  // "we sampled 12% of Workable" — the distinction the whole tool rests on.
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async () => ({
    boards_read: 500,
    slice_total: 7544,
    throttled: { workable: 421 },
  }));
  await new Promise((r) => setTimeout(r, 5));
  const view = getSweep(handle.id)!;
  assert.equal(view.status, "done");
  assert.deepEqual(view.meta.throttled, { workable: 421 });
});

test("boards the sweep recovered by reading them again are counted in its meta", async () => {
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async () => ({
    boards_read: 500,
    slice_total: 500,
    throttled: { workable: 12 },
    throttle_recovered: { workable: 409 },
  }));
  await new Promise((r) => setTimeout(r, 5));
  const view = getSweep(handle.id)!;
  assert.deepEqual(view.meta.throttled, { workable: 12 });
  assert.deepEqual(view.meta.throttle_recovered, { workable: 409 });
});

test("a clean sweep carries no throttle field at all", async () => {
  resetSweeps();
  const handle = startSweep({ roles: ["QA"] }, async () => ({ boards_read: 10, slice_total: 10 }));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(getSweep(handle.id)!.meta.throttled, undefined);
});

// Staff review finding 3: the reuse key ignored include_unclassified, so a strict sweep was handed a running broad one, or the reverse.
for (const [first, second] of [
  [true, false],
  [false, true],
] as const) {
  test(`a sweep with include_unclassified: ${second} is not served by a running one with ${first}`, () => {
    resetSweeps();
    const base = { roles: ["QA Engineer"], freshness_hours: 168 };
    const running = startSweep({ ...base, include_unclassified: first }, () => new Promise(() => {}));
    assert.equal(findEquivalentRunningSweep({ ...base, include_unclassified: second }), null);
    const other = startSweep({ ...base, include_unclassified: second }, () => new Promise(() => {}));
    assert.notEqual(other.id, running.id);
    resetSweeps();
  });
}

test("omitting include_unclassified reuses a running sweep that passed true, its default", () => {
  resetSweeps();
  const base = { roles: ["QA Engineer"], freshness_hours: 168 };
  const running = startSweep({ ...base, include_unclassified: true }, () => new Promise(() => {}));
  assert.equal(findEquivalentRunningSweep(base)?.id, running.id);
  resetSweeps();
});
