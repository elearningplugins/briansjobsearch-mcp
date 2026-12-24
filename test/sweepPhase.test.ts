import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { createServer } from "../src/mcp/server.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { listSweeps, resetSweeps, startSweep, type SweepRunner } from "../src/core/sweepJobs.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";

/** Launch QA finding 4: a sweep that has tried every board says what it is still doing, and a finished one says what it could not read. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetRateLimits();
  resetSweeps();
});

async function call(run: SweepRunner, name: string, args: Record<string, unknown>, settled = false) {
  const server = createServer();
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  await client.listTools();
  try {
    const { id } = startSweep({ roles: ["QA Engineer"], freshness_hours: 24 }, run);
    for (let i = 0; settled && i < 50 && listSweeps()[0]?.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const result = await client.callTool({ name, arguments: { ...args, sweep_id: id } });
    return {
      text: (result.content as Array<{ text: string }>)[0]!.text,
      body: result.structuredContent as { next_step: string; meta: { phase?: string } } | undefined,
    };
  } finally {
    resetSweeps();
    await Promise.all([client.close(), server.close()]);
  }
}

const JOB = {
  id: "1",
  title: "QA Engineer",
  company: "Acme",
  location: "",
  remote: false,
  posted_at: null,
  freshness_confidence: "low",
  source: "greenhouse",
  apply_url: "https://job-boards.greenhouse.io/phase-board/jobs/1234567",
  snippet: "",
  salary: null,
} as Job;

const retrying: SweepRunner = ({ onProgress }) => {
  onProgress({
    boards_read: 1000,
    slice_total: 1000,
    jobs: 5,
    phase: "retrying 50 of 300 rate-limited boards, round 1",
  });
  return new Promise(() => {});
};

test("a sweep past its first pass names the work left instead of 100% and an unread catalog", async () => {
  const { body } = await call(retrying, "sweep_results", {});
  assert.equal(body!.meta.phase, "retrying 50 of 300 rate-limited boards, round 1");
  assert.match(
    body!.next_step,
    /tried all 1000 boards once and is now retrying 50 of 300 rate-limited boards, round 1/,
  );
  assert.match(body!.next_step, /PARTIAL/);
  assert.doesNotMatch(body!.next_step, /100%|most of the catalog is unread/);
});

test("a sweep in its pay pass says the jobs are all in and usable now", async () => {
  const paying: SweepRunner = ({ onProgress }) => {
    onProgress({
      boards_read: 1000,
      slice_total: 1000,
      jobs: 5,
      phase: "checking pay on 10 of 100 catalog candidates",
    });
    return new Promise(() => {});
  };
  const { body } = await call(paying, "sweep_results", {});
  assert.match(body!.next_step, /no more jobs will be added/);
  assert.match(body!.next_step, /usable now/);
});

test("a sweep's progress counts boards attempted, not read, because some could not be read", async () => {
  const reading: SweepRunner = ({ onProgress }) => {
    onProgress({ boards_read: 400, slice_total: 1000, jobs: 5 });
    return new Promise(() => {});
  };
  const { body } = await call(reading, "sweep_results", {});
  assert.match(body!.next_step, /400 of 1000 boards attempted/);
});

test("render_report's refusal in that phase does not say 0% is missing", async () => {
  const job = { title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1", link_status: "confirmed" };
  const { text } = await call(retrying, "render_report", { jobs: [job], open: false });
  assert.match(text, /is now retrying 50 of 300 rate-limited boards/);
  assert.doesNotMatch(text, /other 0%/);
});

test("a finished sweep states its gaps and says to recheck dates in the closing line", async () => {
  const { body } = await call(
    async ({ onJob, onLeg }) => {
      onJob(JOB);
      onLeg?.("catalog", "ATS catalog", { state: "capped", detail: "26695 boards could not be read" });
      return { boards_read: 1000, slice_total: 1000 };
    },
    "sweep_results",
    {},
    true,
  );
  assert.match(body!.next_step, /^Finished: .*1000 of 1000 boards attempted/);
  assert.match(body!.next_step, /Incomplete coverage: ATS catalog capped \(26695 boards could not be read\)/);
  assert.match(body!.next_step, /verify_jobs/);
  assert.match(body!.next_step, /1 of 1 have no known posting date/);
});

test("a finished week-long sweep tells the caller to verify at its own window, not verify_jobs' 24-hour default", async () => {
  const server = createServer();
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  await client.listTools();
  try {
    const { id } = startSweep({ roles: ["QA Engineer"], freshness_hours: 168 }, async ({ onJob }) => {
      onJob(JOB);
      return { boards_read: 10, slice_total: 10 };
    });
    for (let i = 0; i < 50 && listSweeps()[0]?.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const result = await client.callTool({ name: "sweep_results", arguments: { sweep_id: id } });
    const body = result.structuredContent as { next_step: string };
    assert.match(body.next_step, /verify_jobs with freshness_hours: 168/);
    assert.match(body.next_step, /render_report with sweep_id/);
  } finally {
    resetSweeps();
    await Promise.all([client.close(), server.close()]);
  }
});

test("the catalog sweep reports its retry and pay passes as they run", async () => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
  const phases: string[] = [];
  const row: CatalogRow = { source: "greenhouse", token: "phase-board", name: "", country: "", industry: "" };
  let reads = 0;
  await catalogSweep({ roles: ["QA Engineer"], exhaustive: true }, [row], {
    sleep: async () => {},
    recordFamily: () => {},
    onProgress: (progress) => {
      assert.equal(progress.boards_read, 1);
      if (progress.phase) phases.push(progress.phase);
    },
    expand: async ({ boards }) =>
      reads++ === 0
        ? { jobs: [], warnings: [], throttled: { greenhouse: 1 }, throttled_boards: boards, boards: [] }
        : { jobs: [JOB], warnings: [], boards: boards.map((board) => ({ ...board, reachable: true })) },
  });
  assert.deepEqual(phases, [
    "retrying 0 of 1 rate-limited boards, round 1",
    "checking pay on 0 of 1 catalog candidates",
  ]);
});

test("a sweep whose catalog has not started says so instead of 0 of 0", async () => {
  const { body } = await call(() => new Promise(() => {}), "sweep_results", {});
  assert.match(body!.next_step, /the board catalog has not started/);
  assert.doesNotMatch(body!.next_step, /0 of 0/);
});
