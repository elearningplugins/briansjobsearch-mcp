import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { fitFindJobs, unverifiedWarning } from "../src/core/findJobs.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import type { FindJobsResult, Job } from "../src/core/types.js";

/** Regression tests for review 77e009a findings 6 to 8: a trimmed answer describes what it carries, a trimmed plan keeps a query, and warnings give way before jobs. */

const job = (n: number): Job => ({
  id: `j${n}`,
  title: `QA Engineer ${n}`,
  company: `Company ${n}`,
  location: "Remote",
  remote: true,
  posted_at: "2026-12-01T00:00:00.000Z",
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: `https://job-boards.greenhouse.io/c${n}/jobs/${n}`,
  snippet: "x".repeat(150),
  salary: null,
  link_status: "confirmed",
});

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2));

function tenJobs(unverifiedLast: boolean): FindJobsResult {
  const jobs = Array.from({ length: 10 }, (_, i) => job(i));
  const urls = unverifiedLast ? [jobs[9]!.apply_url] : [];
  if (unverifiedLast) jobs[9] = { ...jobs[9]!, link_status: "unconfirmed" };
  return {
    jobs,
    warnings: [
      "Full catalog sweep s-1 is running in the background.",
      ...(urls.length ? [unverifiedWarning(urls)] : []),
    ],
    meta: {
      provider: "fixture",
      queried_sources: ["greenhouse"],
      counts: {
        raw_hits: 10,
        after_dedupe: 10,
        after_freshness: 10,
        after_liveness: 10,
        returned: 10,
        unverified_live: urls.length,
      },
      unverified_urls: urls,
      elapsed_ms: 1,
      sweep: { id: "s-1", status: "running" },
    },
  } as FindJobsResult;
}

test("a trimmed find_jobs answer counts and names only the jobs it carries", () => {
  const fit = fitFindJobs(tenJobs(true), 4_500)!;
  assert.ok(fit, "fits");
  assert.equal(fit.meta.counts.returned, fit.jobs.length);
  assert.equal(fit.meta.omitted_jobs, 10 - fit.jobs.length);
  assert.equal(fit.meta.counts.unverified_live, 0);
  assert.deepEqual(fit.meta.unverified_urls, []);
  assert.ok(!fit.warnings.some((w) => w.includes("/c9/jobs/9")), "no warning names a job that is not in the answer");
  assert.doesNotMatch(fit.warnings[0]!, /lower limit/);
});

test("a larger response cap never turns a fitted answer into a failure", () => {
  const result = tenJobs(false);
  let kept = -1;
  for (let cap = 3_000; cap <= 6_000; cap += 20) {
    const fit = fitFindJobs(result, cap);
    if (kept >= 0) assert.ok(fit, `fitted below ${cap} but not at ${cap}`);
    if (fit) {
      assert.ok(size(fit) <= cap);
      assert.ok(fit.jobs.length >= Math.max(kept, 0), `kept ${kept} jobs below ${cap}, ${fit.jobs.length} at it`);
      kept = fit.jobs.length;
    }
  }
  assert.ok(kept > 0);
});

test("a plan-only plan_search under a small cap keeps one search and one discovery query", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["greenhouse"], full_sweep: false },
    { maxBytes: 4_500 },
  );
  assert.ok(size(plan) <= 4_500, `plan is ${size(plan)} bytes`);
  assert.ok(plan.searches.length >= 1, "a search survives");
  assert.ok(plan.board_discovery.length >= 1, "a discovery query survives");
});

test("a page that can hold two jobs or one job and a long warning holds the two jobs", async () => {
  const store = new InMemorySweepStore();
  const handle = store.start({ roles: ["QA"] } as never, async (ctx) => {
    ctx.onJob(job(1));
    ctx.onJob(job(2));
    ctx.onWarning?.("w".repeat(650));
    return { boards_read: 1, slice_total: 1 };
  });
  await delay(5);
  const found = store.lookup(handle.id);
  if (found.kind !== "found") return assert.fail("missing sweep");
  const bare = sweepResultsStructured({ ...found.view, warnings: [] }, { next_step: "next" }) as {
    structuredContent: unknown;
  };
  const cap = size(bare.structuredContent) + 120;
  const page = sweepResultsStructured(found.view, { next_step: "next", max_bytes: cap }) as unknown as {
    structuredContent: { jobs: Job[]; warnings: string[] };
  };
  assert.equal(page.structuredContent.jobs.length, 2);
  assert.match(page.structuredContent.warnings.at(-1)!, /not shown/);
});
