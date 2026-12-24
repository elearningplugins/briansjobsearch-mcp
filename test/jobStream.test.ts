import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { sweepResultsOutputSchema } from "../src/mcp/outputSchemas.js";

import { JobStream, jobKeys } from "../src/core/jobStream.js";
import { legFilterContracts, buildSweepFilterContract, ALL_FILTERS } from "../src/core/sweepFilterContract.js";
import { sweepInputFromFindJobs } from "../src/core/sweepRunner.js";
import type { Job } from "../src/core/types.js";

function job(over: Partial<Job> = {}): Job {
  return {
    id: "x",
    title: "QA Engineer",
    company: "Acme",
    location: "Remote",
    remote: true,
    workplace: "remote",
    posted_at: "2026-09-04T00:00:00.000Z",
    freshness_confidence: "high",
    source: "greenhouse",
    apply_url: "https://boards.greenhouse.io/acme/jobs/1",
    snippet: "",
    salary: null,
    ...over,
  } as Job;
}

/** A sweep_results page as a host would read it, checked against the tool's declared output schema. */
const sweepPage = (json: string) => z.object(sweepResultsOutputSchema).passthrough().parse(JSON.parse(json));

test("a posting arriving twice by the same URL is published once", () => {
  const stream = new JobStream();
  assert.equal(stream.add(job()).outcome, "added");
  assert.equal(stream.add(job()).outcome, "duplicate");
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.duplicates, 1);
});

// The case the exact `job.id || apply_url` key could not see: one opening published at an ATS URL and again at the company's own mirror of it.
test("the same opening at two URLs is published once, keeping the first-party copy", () => {
  const stream = new JobStream();
  stream.add(job({ source: "careers-pages", apply_url: "https://acme.com/careers/qa", freshness_confidence: "low" }));
  const second = stream.add(job());
  assert.equal(second.outcome, "superseded");
  assert.equal(second.index, 0, "it replaces in place rather than appending");
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.jobs[0]!.source, "greenhouse");
  assert.equal(stream.superseded, 1);
});

test("an aggregator repost never displaces the first-party posting", () => {
  const stream = new JobStream();
  stream.add(job());
  const repost = stream.add(job({ source: "builtin", apply_url: "https://builtin.com/job/1" }));
  assert.equal(repost.outcome, "duplicate");
  assert.equal(stream.jobs[0]!.source, "greenhouse");
});

// Same title, three real cities. Collapsing these would hide two real jobs.
test("the same title in different places stays three postings", () => {
  const stream = new JobStream();
  for (const [i, place] of ["London", "Toronto", "New York"].entries()) {
    stream.add(job({ location: place, apply_url: `https://boards.greenhouse.io/acme/jobs/${i}` }));
  }
  assert.equal(stream.jobs.length, 3);
});

test("an authoritative timestamp wins over a guess at equal authority", () => {
  const stream = new JobStream();
  stream.add(job({ freshness_confidence: "low", posted_at: null }));
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1?gh_src=x" }));
  assert.equal(stream.jobs.length, 1);
  assert.equal(stream.jobs[0]!.freshness_confidence, "high");
});

// A copy with no company name has no fuzzy key.
test("a posting that gains a fuzzy key does not open a second slot", () => {
  const stream = new JobStream();
  stream.add(job({ company: "", title: "" }));
  stream.add(job());
  stream.add(job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }));
  assert.equal(stream.jobs.length, 1);
});

test("a job is keyed by its URL, by company+title+location when it has them, and by the posting id its URL states", () => {
  assert.deepEqual(jobKeys(job({ company: "", title: "" })), [
    "url:https://boards.greenhouse.io/acme/jobs/1",
    "id:greenhouse:1",
  ]);
  assert.equal(jobKeys(job()).length, 3);
  assert.equal(jobKeys(job({ apply_url: "https://example.com/careers" })).length, 2);
});

// Cursor semantics: a caller polling must never receive one opening twice.
test("polling with a cursor never republishes a logical posting", async () => {
  const { startSweep, getSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();
  let publish: ((job: Job) => void) | null = null;
  let finish: (() => void) | null = null;
  const handle = startSweep({ roles: ["QA Engineer"] }, async ({ onJob }) => {
    publish = onJob;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { boards_read: 0, slice_total: 0 };
  });

  await new Promise((r) => setTimeout(r, 5));
  publish!(job({ source: "careers-pages", apply_url: "https://acme.com/careers/qa", freshness_confidence: "low" }));

  const first = getSweep(handle.id)!;
  assert.equal(first.jobs.length, 1);
  const cursor = first.next_cursor;

  // The better copy of the same opening, arriving from another leg.
  publish!(job());
  const second = getSweep(handle.id, { since: cursor })!;
  assert.deepEqual(second.jobs, [], "the same opening is not handed over again");
  assert.equal(second.meta.superseded, 1);
  assert.equal(second.meta.found, 1);

  // And the held copy is the better one, for the finished result.
  assert.equal(getSweep(handle.id)!.jobs[0]!.source, "greenhouse");
  finish!();
  resetSweeps();
});

// #76: a comprehensive producer must not silently stop at the caller's display limit.
test("a full sweep carries no job limit into its producers", () => {
  const input = sweepInputFromFindJobs({ roles: ["QA Engineer"], limit: 25 });
  assert.equal(input.limit, undefined, "the display limit does not reach the producers");
  assert.equal(input.exhaustive, true);
});

test("each leg states which filters it applied, because the legs disagree", () => {
  const legs = legFilterContracts(undefined);
  const byId = new Map(legs.map((l) => [l.leg, l]));

  // The run-level line says location is not applied.
  assert.ok(byId.get("wellfound-roles")!.applies.includes("location"));
  assert.ok(byId.get("catalog")!.not_applied.includes("location"));
  assert.ok(byId.get("catalog")!.applies.includes("country"));

  for (const leg of legs) {
    assert.equal(
      leg.applies.length + leg.not_applied.length,
      ALL_FILTERS.length,
      `${leg.leg} accounts for every filter`,
    );
    for (const filter of leg.applies) assert.ok(!leg.not_applied.includes(filter));
  }
});

test("narrowing sources narrows the per-leg contract too", () => {
  const legs = legFilterContracts(["greenhouse"]).map((l) => l.leg);
  assert.ok(!legs.includes("wellfound-roles"), "a leg that will not run is not described as running");
  const contract = buildSweepFilterContract(
    { roles: ["QA Engineer"], location: "Austin" },
    { roles: ["QA Engineer"], sources: ["greenhouse"] },
  );
  // The sweep keeps jobs in the location's country, so location is applied rather than left to web searches.
  assert.equal(contract.applies.location, "Austin");
  assert.ok(!contract.not_applied.includes("location"));
  assert.ok(contract.legs.length > 0);
});

// P2 from review, reproduced: URL A in one slot, identity B in another, then a record carrying both.
test("a record bridging two identities merges the slots it proves are one", () => {
  const stream = new JobStream();
  // Slot 0: known only by URL — no company or title, so no fuzzy key.
  stream.add(
    job({
      company: "",
      title: "",
      apply_url: "https://acme.com/careers/qa",
      freshness_confidence: "low",
      source: "careers-pages",
    }),
  );
  // Slot 1: known only by identity, at a different URL.
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  assert.equal(stream.jobs.length, 2, "two roads, not yet known to meet");

  // The bridging record: slot 0's URL and slot 1's identity.
  const result = stream.add(job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }));
  assert.equal(result.outcome, "merged");
  assert.equal(stream.jobs.length, 1, "one posting, once");
  assert.equal(stream.merged, 1);
});

// A cursor is an index into the slot array, so a retired slot must not shift the jobs behind it into a position the caller has already read past.
test("merging never shifts a job into a position a cursor has passed", () => {
  const stream = new JobStream();
  stream.add(
    job({
      company: "",
      title: "",
      apply_url: "https://acme.com/careers/qa",
      freshness_confidence: "low",
      source: "careers-pages",
    }),
  );
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  stream.add(job({ company: "Beta", title: "Dev", apply_url: "https://boards.greenhouse.io/beta/jobs/9" }));
  const cursorAfterThree = stream.length;

  stream.add(job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }));
  assert.deepEqual(stream.since(cursorAfterThree), [], "no already-read job is handed over again");
  assert.equal(stream.length, cursorAfterThree, "a merge retires a slot, it does not add one");
  assert.deepEqual(stream.jobs.map((j) => j.company).sort(), ["Acme", "Beta"]);
});

test("a later arrival matching a retired slot's key lands on the survivor", () => {
  const stream = new JobStream();
  stream.add(
    job({
      company: "",
      title: "",
      apply_url: "https://acme.com/careers/qa",
      freshness_confidence: "low",
      source: "careers-pages",
    }),
  );
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  stream.add(job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }));
  const again = stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  assert.equal(again.index, 0, "the retired slot's keys point at the survivor");
  assert.equal(stream.jobs.length, 1);
});

// The batch pipeline collapses this case; the streaming one has to agree.
test("the stream and batch dedupe agree on the bridging case", async () => {
  const { dedupe } = await import("../src/core/dedupe.js");
  const arrivals = [
    job({
      company: "",
      title: "",
      apply_url: "https://acme.com/careers/qa",
      freshness_confidence: "low",
      source: "careers-pages",
    }),
    job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }),
    job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }),
  ];
  const stream = new JobStream();
  for (const arrival of arrivals) stream.add(arrival);
  assert.equal(stream.jobs.length, dedupe(arrivals).length);
});

// P1 from review: cursor space is slot positions, but a byte-truncated page advanced by baseSince + jobs.length.
test("a byte-truncated page resumes at the slot shown, not at a job count", async () => {
  const { sweepResultsStructured } = await import("../src/mcp/sweepResultsResponse.js");
  // Slot 0 retired by a merge; live jobs sit at slots 1 and 3.
  const view = {
    id: "s",
    status: "done" as const,
    jobs: [job({ apply_url: "https://a/1" }), job({ company: "Beta", title: "Dev", apply_url: "https://b/9" })],
    warnings: [],
    cursors: [1, 3],
    next_cursor: 4,
    meta: {
      roles: ["QA"],
      boards_read: 0,
      slice_total: 0,
      found: 2,
      elapsed_ms: 1,
      exhaustive: true,
      superseded: 0,
      duplicates: 0,
      merged: 1,
      legs: [],
    },
  };
  const page = sweepPage(sweepResultsStructured(view, { next_step: "go", max_bytes: 950 }).content[0]!.text!);
  assert.equal(page.jobs.length, 1, "the cap truncated the page");
  assert.equal(page.next_cursor, 2, "after slot 1, the slot actually shown");
  assert.notEqual(page.next_cursor, 1, "a job count would resend the job just shown");
  // Staff review finding 8 reversed this: after a merge leaves gaps, a job's slot is what revised_cursors and retired refer to.
  assert.deepEqual(page.cursors, [1], "each job carries the slot it occupies");
});

test("the stream reports gapped cursors after a merge retires a slot", async () => {
  const { startSweep, getSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();
  let publish: ((j: Job) => void) | null = null;
  let finish: (() => void) | null = null;
  const handle = startSweep({ roles: ["QA"] }, async ({ onJob }) => {
    publish = onJob;
    await new Promise<void>((r) => {
      finish = r;
    });
    return { boards_read: 0, slice_total: 0 };
  });
  await new Promise((r) => setTimeout(r, 5));

  publish!(
    job({
      company: "",
      title: "",
      apply_url: "https://acme.com/careers/qa",
      freshness_confidence: "low",
      source: "careers-pages",
    }),
  );
  publish!(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  publish!(job({ company: "Beta", title: "Dev", apply_url: "https://boards.greenhouse.io/beta/jobs/9" }));
  publish!(job({ apply_url: "https://acme.com/careers/qa", source: "careers-pages" }));

  const view = getSweep(handle.id)!;
  assert.equal(view.jobs.length, 2);
  assert.deepEqual(view.cursors, [0, 2], "slot 1 was retired, so cursor space has a gap");
  assert.equal(view.next_cursor, 3, "the cursor counts slots, not jobs");
  assert.deepEqual(getSweep(handle.id, { since: 3 })!.jobs, [], "nothing is handed over twice");
  finish!();
  resetSweeps();
});

// P1 from review: the payload took its cursor from slot positions while the instruction beside it still said baseSince + jobs.length, so a caller following the words got a job the payload had already handed over.
test("the payload cursor and the instruction beside it agree", async () => {
  const { sweepResultsStructured } = await import("../src/mcp/sweepResultsResponse.js");
  const view = {
    id: "s",
    status: "done" as const,
    jobs: [job({ apply_url: "https://a/1" }), job({ company: "Beta", title: "Dev", apply_url: "https://b/9" })],
    warnings: [],
    cursors: [2, 4],
    next_cursor: 5,
    meta: {
      roles: ["QA"],
      boards_read: 0,
      slice_total: 0,
      found: 2,
      elapsed_ms: 1,
      exhaustive: true,
      superseded: 0,
      duplicates: 0,
      merged: 2,
      legs: [],
    },
  };
  const page = sweepPage(sweepResultsStructured(view, { next_step: "go", max_bytes: 950 }).content[0]!.text!);
  assert.equal(page.jobs.length, 1);
  assert.equal(page.next_cursor, 3, "after the slot actually shown");
  const quoted = /since: (\d+)/.exec(page.next_step)!;
  assert.equal(Number(quoted[1]), page.next_cursor, "the instruction quotes the same cursor");
});

test("a second requisition with the same label is its own row in the stream, not a duplicate", () => {
  const stream = new JobStream();
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  const second = stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/2" }));
  assert.equal(second.outcome, "added", "grouping for display happens after each requisition is checked");
  assert.deepEqual(
    stream.jobs.map((j) => j.apply_url),
    ["https://boards.greenhouse.io/acme/jobs/1", "https://boards.greenhouse.io/acme/jobs/2"],
  );
});

test("a careers-page mirror still folds into the ATS posting it copies", () => {
  const stream = new JobStream();
  stream.add(job({ apply_url: "https://boards.greenhouse.io/acme/jobs/1" }));
  const mirror = stream.add(
    job({ source: "web", apply_url: "https://acme.com/careers/qa", freshness_confidence: "low" }),
  );
  assert.notEqual(mirror.outcome, "added");
  assert.equal(stream.jobs.length, 1);
});

// Staff review finding 12 in the stream: an identity that normalizes to nothing is no identity, so it must not be a key.
test("the stream keeps non-Latin postings at different employers in their own slots", () => {
  const stream = new JobStream();
  stream.add(
    job({
      company: "株式会社サンプル",
      title: "ソフトウェア開発者",
      location: "東京",
      apply_url: "https://jobs.lever.co/s/1",
    }),
  );
  stream.add(
    job({ company: "医療法人さくら", title: "看護師", location: "大阪", apply_url: "https://jobs.lever.co/k/2" }),
  );
  stream.add(job({ company: "—", title: "!!!", apply_url: "https://jobs.lever.co/a/3" }));
  stream.add(job({ company: "***", title: "???", apply_url: "https://jobs.lever.co/b/4" }));
  assert.equal(stream.jobs.length, 4);
  // No label key for a name with no letters, and digits read from a generic path are not a platform's id, so the URL is the only key.
  assert.deepEqual(jobKeys(job({ company: "—", title: "!!!", apply_url: "https://jobs.lever.co/a/3" })), [
    "url:https://jobs.lever.co/a/3",
  ]);
});

// Staff review finding 17: every duplicate walked the whole key index, so 4,000 duplicates against 4,000 jobs took most of a second and 8,000 took over three.
class CountingMap<K, V> extends Map<K, V> {
  walked = 0;
  override *[Symbol.iterator](): MapIterator<[K, V]> {
    for (const entry of super.entries()) {
      this.walked++;
      yield entry;
    }
  }
  override *entries(): MapIterator<[K, V]> {
    yield* this[Symbol.iterator]();
  }
}

test("duplicates and merges never walk the whole key index", () => {
  const stream = new JobStream();
  const counting = new CountingMap<string, number>();
  Object.assign(stream as never, { index: counting });
  const held = Array.from({ length: 2000 }, (_, i) =>
    job({ company: `Company ${i}`, title: "Engineer", apply_url: `https://boards.greenhouse.io/c${i}/jobs/${i}` }),
  );
  for (const posting of held) stream.add(posting);
  for (const posting of held) assert.equal(stream.add({ ...posting }).outcome, "duplicate");
  // A careers-page copy at slot 2000, then the record proving it is slot 0's posting.
  stream.add(
    job({
      company: "",
      title: "",
      apply_url: "https://company0.example/careers/eng",
      source: "careers-pages",
      freshness_confidence: "low",
    }),
  );
  const merged = stream.add({
    ...held[0]!,
    apply_url: "https://company0.example/careers/eng",
    source: "careers-pages",
  });
  assert.equal(merged.outcome, "merged");
  assert.equal(counting.walked, 0, "no operation visited the index as a whole");
  // The retired slot's keys now lead to the survivor.
  assert.equal(
    stream.add(
      job({
        company: "",
        title: "",
        apply_url: "https://company0.example/careers/eng",
        source: "careers-pages",
        freshness_confidence: "low",
      }),
    ).index,
    0,
  );
});
