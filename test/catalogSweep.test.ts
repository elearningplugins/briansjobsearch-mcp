import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  catalogSweep,
  CATALOG_SWEEP_BUDGET_MS,
  CATALOG_SWEEP_PAGE,
  MAX_SWEEP_WARNINGS,
} from "../src/core/catalogSweep.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";
import { urlOf } from "./helpers/urlOf.js";

const realFetch = globalThis.fetch;

test.beforeEach(() => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function boards(n: number, source: CatalogRow["source"] = "ashby"): CatalogRow[] {
  return Array.from({ length: n }, (_, i) => ({
    source,
    token: `board-${i}`,
    name: `Board ${i}`,
    industry: "computer software",
    country: "united states",
  }));
}

function job(token: string): Job {
  return {
    id: token,
    title: "QA Engineer",
    company: token,
    location: "Remote",
    remote: true,
    posted_at: "2026-08-26T00:00:00.000Z",
    freshness_confidence: "high",
    source: "ashby",
    apply_url: `https://jobs.ashbyhq.com/${token}/1`,
    snippet: "",
    salary: null,
  };
}

/** An expander that returns one job per board and costs a fixed time. */
function fakeExpander(costMs: number, hits: (token: string) => boolean, clock: { now: number }) {
  const seen: string[] = [];
  const out = {
    seen,
    roles: [] as string[][],
    expand: async ({ boards: refs, roles }: { boards: Array<{ source: string; token: string }>; roles: string[] }) => {
      for (const ref of refs) seen.push(ref.token);
      out.roles.push(roles);
      clock.now += costMs;
      return { jobs: refs.filter((r) => hits(r.token)).map((r) => job(r.token)), warnings: [] };
    },
  };
  return out;
}

test("the sweep hands expand_boards the caller's raw roles, not widened ones", async () => {
  // expand_boards widens for itself, and widening twice is not idempotent:
  // a second pass turns "QA Engineer" into "Software Engineer", and a live
  // sweep came back full of Site Reliability and Platform Engineer postings.
  const clock = { now: 0 };
  const expander = fakeExpander(10, () => false, clock);
  await catalogSweep({ roles: ["QA Engineer"] }, boards(50), { expand: expander.expand, now: () => clock.now });
  assert.deepEqual(expander.roles, [["QA Engineer"]]);
});

test("a sweep pages through the slice until it runs out of boards", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(100, () => false, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], freshness_hours: 24, limit: 25 }, boards(120), {
    expand,
    now: () => clock.now,
  });
  assert.equal(seen.length, 120, "every board in the slice is read");
  assert.equal(result.meta.pages, 3, `120 boards at ${CATALOG_SWEEP_PAGE} a page`);
  assert.equal(result.meta.exhausted, true);
  assert.deepEqual(result.jobs, []);
});

test("a sweep stops at its time budget, and says it was cut short", async () => {
  const clock = { now: 0 };
  // Each page costs more than the whole budget, so exactly one page runs.
  const { seen, expand } = fakeExpander(CATALOG_SWEEP_BUDGET_MS + 1, () => false, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"] }, boards(500), { expand, now: () => clock.now });
  assert.equal(seen.length, CATALOG_SWEEP_PAGE);
  assert.equal(result.meta.pages, 1);
  assert.equal(result.meta.exhausted, false, "a budgeted stop is not an exhausted slice");
  assert.ok(
    result.warnings.some((w) => w.includes("50") && w.includes("500")),
    `expected a warning naming what was read of what: ${JSON.stringify(result.warnings)}`,
  );
});

test("a sweep stops early once it has the jobs the caller asked for", async () => {
  const clock = { now: 0 };
  // Every board on page one has a job; the caller wants fewer than that.
  const { seen, expand } = fakeExpander(10, () => true, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 10 }, boards(500), {
    expand,
    now: () => clock.now,
  });
  assert.equal(result.meta.pages, 1);
  assert.ok(result.jobs.length >= 10);
  assert.equal(seen.length, CATALOG_SWEEP_PAGE);
  assert.equal(result.meta.exhausted, false);
});

test("a sweep finds a board deep in the slice that one page would have missed", async () => {
  // Second Nature sits at index 472 of the real Ashby US software slice, which
  // is the whole reason paging exists rather than a single capped call.
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, (t) => t === "board-472", clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 25 }, boards(608), {
    expand,
    now: () => clock.now,
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]?.company, "board-472");
  // Page 10 is where it turns up — nine pages of nothing first, which is
  // exactly what a single capped call would have reported as "no jobs".
  assert.ok(result.meta.pages >= 10, `expected at least ten pages, got ${result.meta.pages}`);
  assert.equal(result.meta.exhausted, true, "one job is not the 25 asked for, so the sweep read on");
});

test("a sweep of an empty slice does nothing and says why", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => true, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], sources: ["greenhouse"] }, boards(50, "ashby"), {
    expand,
    now: () => clock.now,
  });
  assert.deepEqual(seen, []);
  assert.equal(result.meta.pages, 0);
  assert.deepEqual(result.jobs, []);
  assert.ok(result.warnings.some((w) => /catalog/i.test(w)));
});

test("a page that throws does not end the sweep", async () => {
  // One unreachable board must not cost the pages behind it.
  const clock = { now: 0 };
  let calls = 0;
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    clock.now += 10;
    if (++calls === 1) throw new Error("network went away");
    return { jobs: [job(refs[0]!.token)], warnings: [] };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 25 }, boards(150), {
    expand,
    now: () => clock.now,
  });
  assert.equal(result.meta.pages, 3);
  assert.equal(result.jobs.length, 2, "the two pages after the failure still counted");
  assert.ok(result.warnings.some((w) => /network went away/.test(w)));
});

test("the sweep filters the catalog by the country and industry it was given", async () => {
  const clock = { now: 0 };
  const catalog: CatalogRow[] = [
    { source: "ashby", token: "us-soft", name: "", industry: "computer software", country: "united states" },
    { source: "ashby", token: "uk-soft", name: "", industry: "computer software", country: "united kingdom" },
    { source: "ashby", token: "us-health", name: "", industry: "hospital & health care", country: "united states" },
  ];
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep({ roles: ["QA"], country: "united states", industry: "computer software" }, catalog, {
    expand,
    now: () => clock.now,
  });
  assert.deepEqual(seen, ["us-soft"]);
});

test("property: a sweep never reads a board twice, and never one outside the slice", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 300 }), fc.integer({ min: 1, max: 200 }), async (size, limit) => {
      const clock = { now: 0 };
      const { seen, expand } = fakeExpander(1, () => false, clock);
      const catalog = boards(size);
      await catalogSweep({ roles: ["QA"], limit }, catalog, { expand, now: () => clock.now });
      assert.equal(new Set(seen).size, seen.length, "no board is read twice");
      const known = new Set(catalog.map((r) => r.token));
      for (const token of seen) assert.ok(known.has(token));
    }),
    { numRuns: 40 },
  );
});

// ---------------------------------------------------------------------------
// Exhaustive sweeps: reading the whole catalog rather than a budgeted sample
// ---------------------------------------------------------------------------

test("an exhaustive sweep reads every board, however long that takes", async () => {
  const clock = { now: 0 };
  // Each page costs far more than any default budget would allow.
  const { seen, expand } = fakeExpander(60_000, () => false, clock);
  const result = await catalogSweep({ roles: ["QA"], exhaustive: true }, boards(500), { expand, now: () => clock.now });
  assert.equal(seen.length, 500, "a budget must not cut an exhaustive sweep short");
  assert.equal(result.meta.exhausted, true);
});

test("an exhaustive sweep does not stop when it has enough jobs", async () => {
  // "Enough" is a sampling idea. Asked for everything, everything is read.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => true, clock);
  const result = await catalogSweep({ roles: ["QA"], limit: 5, exhaustive: true }, boards(200), {
    expand,
    now: () => clock.now,
  });
  assert.equal(seen.length, 200);
  assert.ok(result.jobs.length >= 5);
});

test("a sweep reports each job as it is found, not only at the end", async () => {
  // A sweep of the whole catalog runs for many minutes; results that arrive
  // only at the end are results nobody watches.
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, (t) => t === "board-3" || t === "board-77", clock);
  const streamed: string[] = [];
  await catalogSweep({ roles: ["QA"], exhaustive: true }, boards(120), {
    expand,
    now: () => clock.now,
    onJob: (job) => streamed.push(job.company),
  });
  assert.deepEqual(streamed, ["board-3", "board-77"]);
});

test("concurrency reads several pages at once without reading any board twice", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  const result = await catalogSweep({ roles: ["QA"], exhaustive: true, concurrency: 4 }, boards(400), {
    expand,
    now: () => clock.now,
  });
  assert.equal(seen.length, 400);
  assert.equal(new Set(seen).size, 400, "no board is read twice");
  assert.equal(result.meta.boards_read, 400);
});

test("a sweep can resume where an earlier one stopped", async () => {
  // A run of this length gets interrupted; starting over is not an answer.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep({ roles: ["QA"], exhaustive: true, start_offset: 300 }, boards(400), {
    expand,
    now: () => clock.now,
  });
  assert.equal(seen.length, 100);
  assert.equal(seen[0], "board-300");
});

// ---------------------------------------------------------------------------
// Family memory: reading the likely boards first
// ---------------------------------------------------------------------------

test("a sweep records the boards whose postings matched", async () => {
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, (t) => t === "board-2", clock);
  const recorded: Array<{ boards: unknown[]; family: string | null }> = [];
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(50), {
    expand,
    now: () => clock.now,
    recordFamily: (b, family) => recorded.push({ boards: b, family }),
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.family, "qa", "the family, derived from the role");
  assert.deepEqual(recorded[0]!.boards, [{ source: "ashby", token: "board-2" }]);
});

test("a match is attributed to the board it actually came from", async () => {
  // Substring matching gets this wrong in a way that quietly poisons the
  // memory: the token "ashby" appears in every jobs.ashbyhq.com URL, so a
  // board called "ashby" was recorded as having carried every QA role anyone
  // found anywhere on the platform.
  const clock = { now: 0 };
  const recorded: string[] = [];
  const expand = async (_input: { boards: Array<{ source: string; token: string }> }) => ({
    jobs: [
      {
        id: "1",
        title: "QA Engineer",
        company: "Real Co",
        location: "",
        remote: false,
        posted_at: "2026-08-26T00:00:00.000Z",
        freshness_confidence: "high" as const,
        source: "ashby",
        apply_url: "https://jobs.ashbyhq.com/real-co/123",
        snippet: "",
        salary: null,
      },
    ],
    warnings: [],
  });
  await catalogSweep(
    { roles: ["QA Engineer"], exhaustive: true },
    [
      { source: "ashby", token: "ashby", name: "", industry: "computer software", country: "united states" },
      { source: "ashby", token: "real-co", name: "", industry: "computer software", country: "united states" },
    ],
    { expand, now: () => clock.now, recordFamily: (b) => recorded.push(...b.map((x) => x.token)) },
  );
  assert.deepEqual(recorded, ["real-co"]);
});

test("nothing is recorded when nothing matched", async () => {
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, () => false, clock);
  const recorded: unknown[] = [];
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(50), {
    expand,
    now: () => clock.now,
    recordFamily: (b) => recorded.push(b),
  });
  assert.deepEqual(recorded, []);
});

test("boards known for the family are read before the rest", async () => {
  // The payoff: a budgeted sweep that stops early stops having read the boards
  // most likely to answer, rather than an arbitrary first fifty.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(150), {
    expand,
    now: () => clock.now,
    knownForFamily: () => new Set(["ashby:board-140", "ashby:board-99"]),
  });
  // Known boards come first; among themselves they keep catalog order, so
  // that a sweep stays reproducible and can still be resumed by offset.
  assert.deepEqual(seen.slice(0, 2), ["board-99", "board-140"]);
  assert.equal(seen.length, 150, "ordering is not filtering");
});

test("a role with no known family is swept in catalog order", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep({ roles: ["Underwater Basket Weaver"], exhaustive: true }, boards(60), {
    expand,
    now: () => clock.now,
    knownForFamily: () => new Set(["ashby:board-50"]),
  });
  assert.equal(seen[0], "board-0", "no family, no reordering");
});

test("warnings do not grow without bound over a sweep of thousands of pages", async () => {
  // Every page of an unreachable-board-heavy slice adds warnings, and a sweep
  // is 2,500 pages. Holding all of them for ninety minutes is a leak, and
  // returning them is a response nobody can read.
  const clock = { now: 0 };
  const expand = async () => ({ jobs: [], warnings: [`board ${Math.random()} could not be read`] });
  const result = await catalogSweep({ roles: ["QA"], exhaustive: true }, boards(3_000), {
    expand,
    now: () => clock.now,
  });
  assert.ok(result.warnings.length <= MAX_SWEEP_WARNINGS + 1, `kept ${result.warnings.length}`);
  assert.ok(
    result.warnings.some((w) => /more warning/i.test(w)),
    "and it says how many it dropped rather than pretending there were none",
  );
});

test("a budget stops a sweep before the next page, not after it", async () => {
  // Checking the clock only after a page means always overrunning by one, and
  // a page is fifty boards.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(9_000, () => false, clock);
  await catalogSweep({ roles: ["QA"], budget_ms: 10_000 }, boards(500), { expand, now: () => clock.now });
  // One page fits in the budget; the second would end at 18s, so it is not started.
  assert.equal(seen.length, CATALOG_SWEEP_PAGE);
});

// ---------------------------------------------------------------------------
// The budget's hard half (#12)
// ---------------------------------------------------------------------------

test("a budgeted sweep aborts reads inside a page, not just the next page", async (t) => {
  // The page check decides whether to *start* fifty boards. It cannot help with
  // one of those fifty that has stopped answering: that board runs to its own
  // timeout, past the deadline, however carefully the page was chosen.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  let calls = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      calls++;
      init.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
    })) as unknown as typeof fetch;

  const started = Date.now();
  // Real expandBoards, so the deadline has to travel the whole way to a reader.
  const result = await catalogSweep({ roles: ["QA Engineer"], budget_ms: 200, limit: 5 }, boards(3));
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 5_000, `took ${elapsed}ms, against three boards at a 15s timeout each`);
  assert.ok(calls > 0, "the reads were started");
  assert.deepEqual(result.jobs, []);
});

test("a board the deadline cut off is not reported as unreadable", async (t) => {
  // "Could not be read" means the token is wrong or the board is not public.
  // Saying it about a board we simply ran out of time for sends the caller
  // hunting a broken board that is not broken.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
    })) as unknown as typeof fetch;

  const result = await catalogSweep({ roles: ["QA Engineer"], budget_ms: 200, limit: 5 }, boards(3));
  const text = result.warnings.join(" ");
  assert.equal(/could not be read — the token may be wrong/.test(text), false, text);
  assert.match(text, /not read before the time budget ran out/);
});

test("an exhaustive sweep keeps no clock, because that is what the mode is for", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  let aborted = false;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    init.signal?.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    return { ok: true, status: 200, text: async () => JSON.stringify({ jobs: [] }) } as Response;
  }) as unknown as typeof fetch;

  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true, budget_ms: 1 }, boards(2));
  assert.equal(aborted, false, "deep_sweep exists precisely to ignore a clock");
});

// ---------------------------------------------------------------------------
// Reading the likely boards first
// ---------------------------------------------------------------------------

/** Boards with industries and platforms of our choosing, in a fixed order. */
function mixed(spec: Array<[CatalogRow["source"], string, string]>): CatalogRow[] {
  return spec.map(([source, token, industry]) => ({
    source,
    token,
    name: token,
    industry,
    country: "united states",
  }));
}

/** Ordering-only deps: nothing read from the developer's own family memory. */
const noMemory = {
  knownForFamily: () => new Set<string>(),
};

test("the industries a role concentrates in are read before the ones it does not", async () => {
  // The catalog's one field that bears on the question. A software engineering
  // role is likelier to sit on a software company's board than a dental
  // practice's, so the software companies are read first — and the dental
  // practice is still read, immediately afterwards, in catalog order.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep(
    { roles: ["Software Engineer"], exhaustive: true },
    mixed([
      ["ashby", "dentist", "medical practice"],
      ["ashby", "haulage", "transportation/trucking/railroad"],
      ["ashby", "saas", "computer software"],
      ["ashby", "unrecorded", ""],
      ["ashby", "webco", "internet"],
    ]),
    { expand, now: () => clock.now, ...noMemory },
  );
  assert.deepEqual(seen, ["saas", "webco", "dentist", "haulage", "unrecorded"]);
});

test("a nurse search is not ordered by a software family's industries", async () => {
  // The hazard of a single global order: 13 of the 15 titles anyone benchmarks
  // are white-collar, and a tech-weighted order applied to a clinical search
  // makes that search worse than catalog order would have.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep(
    { roles: ["Registered Nurse"], exhaustive: true },
    mixed([
      ["ashby", "saas", "computer software"],
      ["ashby", "clinic", "medical practice"],
      ["ashby", "hospital", "hospital & health care"],
    ]),
    { expand, now: () => clock.now, ...noMemory },
  );
  assert.deepEqual(seen, ["clinic", "hospital", "saas"]);
});

test("a role with no known family says so, instead of reading quietly for an hour", async () => {
  // The failure this exists to explain: a sweep with no ordering signal reads
  // 126,000 boards in shipped order, and nothing anywhere said why the first
  // result took an hour to arrive.
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, () => false, clock);
  const result = await catalogSweep({ roles: ["Underwater Basket Weaver"], exhaustive: true }, boards(10), {
    expand,
    now: () => clock.now,
    ...noMemory,
  });
  assert.match(result.warnings.join(" "), /did not match a known role family/);
});

test("a recognised role is not warned about", async () => {
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, () => false, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(10), {
    expand,
    now: () => clock.now,
    ...noMemory,
  });
  assert.equal(/did not match a known role family/.test(result.warnings.join(" ")), false);
});

test("warnings are raised while the sweep runs, not only when it ends", async () => {
  // A background sweep hands its result back after an hour or two, which is
  // long past the moment a warning was worth having.
  const clock = { now: 0 };
  const streamed: string[] = [];
  let seenByPageTwo = -1;
  let page = 0;
  const expand = async () => {
    page++;
    if (page === 2) seenByPageTwo = streamed.length;
    clock.now += 10;
    return { jobs: [], warnings: [`page ${page} had an unreachable board`] };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(150), {
    expand,
    now: () => clock.now,
    onWarning: (w) => streamed.push(w),
    ...noMemory,
  });
  assert.ok(seenByPageTwo >= 1, `page one's warning had not been delivered by page two (${seenByPageTwo})`);
  assert.deepEqual(streamed, result.warnings);
});

test("boards a platform refused are counted per platform, and said once for the run", async () => {
  // A page-level warning is capped at fifty and never adds up, so a sweep that
  // tripped a limit reported a fraction of a platform as though that were its
  // contents. `boards_read` counts a refusal, because it cost a request.
  const clock = { now: 0 };
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    clock.now += 10;
    return {
      jobs: [],
      warnings: [],
      throttled: { ashby: refs.length },
    };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(120), {
    expand,
    now: () => clock.now,
    ...noMemory,
  });
  assert.deepEqual(result.meta.throttled, { ashby: 120 }, "summed across pages");
  const text = result.warnings.join(" ");
  assert.match(text, /120 board\(s\) were refused with HTTP 429/);
  assert.match(text, /ashby 120/);
  assert.match(text, /sampled rather than read/);
});

test("a sweep nobody throttled says nothing about throttling", async () => {
  const clock = { now: 0 };
  const { expand } = fakeExpander(10, () => false, clock);
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(50), {
    expand,
    now: () => clock.now,
    ...noMemory,
  });
  assert.equal(result.meta.throttled, undefined);
  assert.equal(/HTTP 429/.test(result.warnings.join(" ")), false);
});

test("refusals from several platforms are reported per platform, worst first", async () => {
  const clock = { now: 0 };
  let page = 0;
  const expand = async () => {
    page++;
    clock.now += 10;
    const throttled: Record<string, number> = page === 1 ? { lever: 2 } : { ashby: 40, lever: 1 };
    return { jobs: [], warnings: [], throttled };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(100), {
    expand,
    now: () => clock.now,
    ...noMemory,
  });
  assert.deepEqual(result.meta.throttled, { lever: 3, ashby: 40 });
  assert.match(result.warnings.join(" "), /ashby 40, lever 3/);
});

/** An expander whose named boards answer 429 for their first `refusals` reads, then return one job each. */
function refusingExpander(refusing: Set<string>, refusals: number) {
  const reads = new Map<string, number>();
  const calls: string[][] = [];
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    calls.push(refs.map((r) => r.token));
    const throttledBoards: Array<{ source: string; token: string }> = [];
    const jobs: Job[] = [];
    for (const ref of refs) {
      const n = (reads.get(ref.token) ?? 0) + 1;
      reads.set(ref.token, n);
      if (refusing.has(ref.token) && n <= refusals) throttledBoards.push(ref);
      else if (refusing.has(ref.token)) jobs.push(job(ref.token));
    }
    const throttled: Record<string, number> = {};
    for (const ref of throttledBoards) throttled[ref.source] = (throttled[ref.source] ?? 0) + 1;
    return { jobs, warnings: [], throttled, throttled_boards: throttledBoards };
  };
  return { expand, reads, calls };
}

test("boards refused with 429 are read again after a pause, and their postings are returned", async () => {
  // The run-level warning has always said "sweep them again after a pause"; nothing did, so every refused board's postings were simply missing.
  const refusing = new Set(["board-3", "board-70"]);
  const { expand, reads } = refusingExpander(refusing, 1);
  const pauses: number[] = [];
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(100), {
    expand,
    sleep: async (ms: number) => {
      pauses.push(ms);
    },
    ...noMemory,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.id).sort(),
    ["board-3", "board-70"],
    "the postings behind the refusal are found on the retry",
  );
  assert.equal(reads.get("board-3"), 2, "a refused board is read exactly once more");
  assert.equal(reads.get("board-4"), 1, "a board that answered is not read again");
  assert.ok(pauses.length >= 1 && pauses[0]! > 0, "the retry waits before asking the platform again");
  assert.equal(result.meta.throttled, undefined, "nothing is left refused once the retry recovered it");
  assert.deepEqual(result.meta.throttle_recovered, { ashby: 2 });
  assert.match(result.warnings.join(" "), /2 board\(s\) refused with HTTP 429 were read again after a pause/);
  assert.equal(/were refused with HTTP 429 during this sweep/.test(result.warnings.join(" ")), false);
});

test("a retry round interleaves refused boards across platforms, so one cooling host does not fill a page", async () => {
  // Refused boards were retried in the order they were refused, fifty at a time, so a page was all one platform and its host gate serialised it.
  const catalog = [
    ...boards(60, "workable").map((r) => ({ ...r, token: `wk-${r.token}` })),
    ...boards(60, "workday").map((r) => ({ ...r, token: `wd-${r.token}` })),
  ];
  const refusing = new Set(catalog.map((r) => r.token));
  const { expand, calls } = refusingExpander(refusing, 1);
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, catalog, {
    expand,
    sleep: async () => {},
    ...noMemory,
  });
  // The first pass reads all 120 boards; every page after that is a retry.
  const retryPages: string[][] = [];
  let read = 0;
  for (const page of calls) {
    if (read >= catalog.length) retryPages.push(page);
    read += page.length;
  }
  assert.ok(retryPages.length, "the refused boards were retried");
  const head = retryPages[0]!.slice(0, 6).map((t) => t.slice(0, 2));
  assert.deepEqual(head, ["wk", "wd", "wk", "wd", "wk", "wd"], "taken in turn, platform by platform");
  const retried = retryPages.flat();
  assert.equal(new Set(retried).size, retried.length, "no board is asked twice in a round");
  assert.equal(retried.length, catalog.length, "and every refused board is asked again");
});

test("boards still refused after every retry are reported as refused, with what the retries recovered", async () => {
  const refusing = new Set(["board-1", "board-2", "board-3"]);
  // board-1 and board-2 recover on the second retry; board-3 never does within the rounds allowed.
  const { expand, reads } = refusingExpander(refusing, 2);
  const stubborn = async (args: { boards: Array<{ source: string; token: string }>; roles: string[] }) => {
    const out = await expand(args);
    const still = args.boards.filter((b) => b.token === "board-3");
    const jobs = out.jobs.filter((j) => j.id !== "board-3");
    const throttledBoards = [...out.throttled_boards.filter((b) => b.token !== "board-3"), ...still];
    const throttled: Record<string, number> = {};
    for (const ref of throttledBoards) throttled[ref.source] = (throttled[ref.source] ?? 0) + 1;
    return { jobs, warnings: [], throttled, throttled_boards: throttledBoards };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(10), {
    expand: stubborn,
    sleep: async () => {},
    ...noMemory,
  });
  assert.deepEqual(result.jobs.map((j) => j.id).sort(), ["board-1", "board-2"]);
  assert.deepEqual(result.meta.throttled, { ashby: 1 }, "only what is still refused counts as refused");
  assert.deepEqual(result.meta.throttle_recovered, { ashby: 2 });
  assert.ok((reads.get("board-3") ?? 0) <= 3, "the retries are bounded");
  const text = result.warnings.join(" ");
  assert.match(text, /1 board\(s\) were refused with HTTP 429 during this sweep \(ashby 1\)/);
  assert.match(text, /2 board\(s\) refused with HTTP 429 were read again after a pause/);
});

test("a retry that fails for another reason does not count as a recovery", async () => {
  let requests = 0;
  globalThis.fetch = (async () => new Response("", { status: ++requests === 1 ? 429 : 404 })) as typeof fetch;
  const catalog = [{ ...boards(1)[0]!, token: "retry-unreachable" }];
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, catalog, {
    sleep: async () => {},
    ...noMemory,
  });
  assert.equal(requests, 2);
  assert.equal(result.meta.throttle_recovered, undefined);
  assert.equal(result.meta.throttled, undefined);
  assert.match(result.warnings.join(" "), /could not be read.*retry-unreachable/);
  assert.doesNotMatch(result.warnings.join(" "), /were rate-limited/);
});

test("a budgeted sweep does not stop to retry refused boards", async () => {
  // A budgeted sweep is a sample under a caller's clock; pausing for a minute to retry would spend a deadline that is not ours.
  const clock = { now: 0 };
  const { expand, reads } = refusingExpander(new Set(["board-0"]), 1);
  let slept = false;
  const result = await catalogSweep({ roles: ["QA Engineer"], limit: 1000 }, boards(50), {
    expand,
    now: () => clock.now,
    sleep: async () => {
      slept = true;
    },
    ...noMemory,
  });
  assert.equal(slept, false);
  assert.equal(reads.get("board-0"), 1);
  assert.deepEqual(result.meta.throttled, { ashby: 1 });
});

test("an expander that names no refused boards is never retried", async () => {
  // Counts alone say how many were refused but not which, and guessing would re-read boards that answered.
  const clock = { now: 0 };
  let calls = 0;
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    calls++;
    clock.now += 10;
    return { jobs: [], warnings: [], throttled: { ashby: refs.length } };
  };
  const result = await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, boards(60), {
    expand,
    now: () => clock.now,
    sleep: async () => {
      throw new Error("must not pause when there is nothing to retry");
    },
    ...noMemory,
  });
  assert.equal(calls, 2, "two pages, read once each");
  assert.deepEqual(result.meta.throttled, { ashby: 60 });
});

test("every family the caller asked about is read early, not just the first", async () => {
  // Keying the ordering on roles[0] ordered a whole sweep towards one role at
  // the expense of the others. Measured on the shipped catalog, a Software
  // Engineer + Registered Nurse sweep read zero healthcare boards in its first
  // five thousand — worse for the nurse half than no ordering at all.
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep(
    { roles: ["Software Engineer", "Registered Nurse"], exhaustive: true },
    mixed([
      ["ashby", "haulage", "transportation/trucking/railroad"],
      ["ashby", "clinic", "medical practice"],
      ["ashby", "saas", "computer software"],
    ]),
    { expand, now: () => clock.now, ...noMemory },
  );
  assert.deepEqual(seen.slice(0, 2).sort(), ["clinic", "saas"], "both families come before the unrelated board");
  assert.equal(seen[2], "haulage");
});

test("boards known for any of the asked-about families are read first", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  await catalogSweep(
    { roles: ["Software Engineer", "Registered Nurse"], exhaustive: true },
    mixed([
      ["ashby", "a", ""],
      ["ashby", "b", ""],
      ["ashby", "c", ""],
    ]),
    {
      expand,
      now: () => clock.now,
      // Each family remembers a different board; both must be promoted.
      knownForFamily: (family) =>
        family === "software engineer"
          ? new Set(["ashby:c"])
          : family === "nurse"
            ? new Set(["ashby:b"])
            : new Set<string>(),
    },
  );
  assert.deepEqual(seen.slice(0, 2).sort(), ["b", "c"]);
});

test("a board is remembered for the family of the posting, not of the query", async () => {
  // Filing every board under the first family would tell a later nurse search
  // that a software company carries nursing roles.
  const clock = { now: 0 };
  const recorded: Array<{ tokens: string[]; family: string | null }> = [];
  const expand = async ({ boards: refs }: { boards: Array<{ source: string; token: string }> }) => {
    clock.now += 10;
    return {
      jobs: refs.map((r) => ({
        ...job(r.token),
        title: r.token === "clinic" ? "Registered Nurse" : "Software Engineer",
      })),
      warnings: [],
    };
  };
  await catalogSweep(
    { roles: ["Software Engineer", "Registered Nurse"], exhaustive: true },
    mixed([
      ["ashby", "clinic", "medical practice"],
      ["ashby", "saas", "computer software"],
    ]),
    {
      expand,
      now: () => clock.now,
      knownForFamily: () => new Set<string>(),
      recordFamily: (boards, family) => recorded.push({ tokens: boards.map((b) => b.token), family }),
    },
  );
  const byFamily = new Map(recorded.map((r) => [r.family, r.tokens]));
  assert.deepEqual(byFamily.get("nurse"), ["clinic"]);
  assert.deepEqual(byFamily.get("software engineer"), ["saas"]);
});

test("one recognised role among several unrecognised ones still orders the sweep", async () => {
  const clock = { now: 0 };
  const { seen, expand } = fakeExpander(10, () => false, clock);
  const result = await catalogSweep(
    { roles: ["Underwater Basket Weaver", "Registered Nurse"], exhaustive: true },
    mixed([
      ["ashby", "saas", "computer software"],
      ["ashby", "clinic", "medical practice"],
    ]),
    { expand, now: () => clock.now, ...noMemory },
  );
  assert.equal(seen[0], "clinic");
  assert.equal(
    /did not match a known role family/.test(result.warnings.join(" ")),
    false,
    "one recognised role is enough — the sweep is ordered, so there is nothing to warn about",
  );
});

test("a sweep enriches the postings it returns with pay, once, at the end", async () => {
  // Per page, pay is skipped on purpose: most of what a page finds is
  // discarded. The bug was never switching it back on, so a caller rendering
  // straight from sweep results got "salary not stated" throughout.
  const original = globalThis.fetch;
  const detailCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io") && url.includes("/jobs/")) {
      detailCalls.push(url);
      return new Response(JSON.stringify({ content: "<p>The base salary range is $130,000 - $160,000.</p>" }), {
        status: 200,
      });
    }
    if (url.includes("boards-api.greenhouse.io")) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              title: "QA Engineer",
              absolute_url: "https://boards.greenhouse.io/acme/jobs/77",
              location: { name: "Austin, TX" },
              first_published: new Date().toISOString(),
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;

  try {
    const result = await catalogSweep({ roles: ["QA Engineer"], freshness_hours: 48, limit: 10 }, [
      { source: "greenhouse", token: "acme" } as never,
    ]);
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0]!.salary, "$130,000 - $160,000", "the survivor was enriched");
    assert.equal(detailCalls.length, 1, "one request, for the one job returned");
  } finally {
    globalThis.fetch = original;
  }
});

test("the pay pass shares the sweep clock, except when exhaustive mode removes it", async () => {
  // A fresh copy of `budget` here doubled the documented run time. It also
  // imposed the default twelve-second clock on exhaustive sweeps and silently
  // left most of their postings unenriched.
  const source = readFileSync(resolve(process.cwd(), "src/core/catalogSweep.ts"), "utf8");
  assert.match(
    source,
    /input\.exhaustive\s*\?\s*undefined\s*:\s*Math\.max\(0,\s*started\s*\+\s*budget\s*-\s*now\(\)\)/,
  );
  assert.doesNotMatch(source, /withDeadline\(budget,\s*\(\)\s*=>\s*attachSalaries\(jobs\)\)/);
});

test("a sweep cancelled while its first retry is in flight still lists every board awaiting that retry", async () => {
  const all = boards(100);
  const refusing = new Set(all.map((b) => b.token));
  const { expand } = refusingExpander(refusing, 5);
  const controller = new AbortController();
  let retrying = false;
  let read: (() => Array<{ token: string; reason: string }>) | undefined;
  let seenMidRetry: number | undefined;
  const hanging = async (args: { boards: Array<{ source: string; token: string }>; roles: string[] }) => {
    if (!retrying) return expand(args);
    seenMidRetry = read!().filter((b) => b.reason === "rate_limited").length;
    controller.abort(new Error("cancelled"));
    throw controller.signal.reason;
  };
  await assert.rejects(
    catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, all, {
      expand: hanging,
      signal: controller.signal,
      onSkipped: (reader) => {
        read = reader;
      },
      sleep: async () => {
        retrying = true;
      },
      ...noMemory,
    }),
  );
  assert.equal(seenMidRetry, 100, "boards awaiting their retry stay listed while it runs");
  const after = read!();
  assert.equal(after.length, 100, "and are all still listed once the sweep is cancelled");
  assert.ok(after.every((b) => b.reason === "rate_limited"));
});
