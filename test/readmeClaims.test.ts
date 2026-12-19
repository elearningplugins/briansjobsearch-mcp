import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { checkFlags, parseArgs } from "../src/cli/args.js";
import { expandInputFromFlags } from "../src/cli/inputs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { buildSearchPlan } from "../src/core/searchPlan.js";
import type { SweepView } from "../src/core/sweepJobs.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import { urlOf } from "./helpers/urlOf.js";

/** Behaviour the README states, checked against the code after a review found the two disagreeing. */

// The catalog includes boards learned on this machine, and the other test files running now share that file.
process.env.BJS_LEARNED_BOARDS = join(tmpdir(), `bjs-readme-claims-${process.pid}.jsonl`);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetRateLimits();
});

test("a catalog search that matches nothing is an answer a client accepts, and says what the catalog holds", async () => {
  const [client, server] = [new Client({ name: "t", version: "0" }), createServer()];
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  // The client checks answers against the output schema only for tools it has listed.
  await client.listTools();
  try {
    for (const args of [{ sources: ["apple"] }, { sources: ["ashby"], industry: "no such industry" }]) {
      const result = await client.callTool({ name: "catalog_boards", arguments: args });
      assert.notEqual(result.isError, true, JSON.stringify(result.content).slice(0, 300));
      const body = result.structuredContent as { total: number; catalog: Array<{ source: string; boards: number }> };
      assert.equal(body.total, 0);
      assert.ok(body.catalog.some((row) => row.source === "ashby" && row.boards > 1000));
    }
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});

test("a plan has no catalog step for a platform the catalog holds no boards for", () => {
  for (const source of ["apple", "jobdiva"]) {
    assert.equal(buildSearchPlan({ roles: ["QA Engineer"], sources: [source] }).catalog, undefined, source);
  }
  assert.ok(buildSearchPlan({ roles: ["QA Engineer"], sources: ["ashby"] }).catalog);
});

const ID = "6ed76ce8-4156-4b60-b120-403538bd66cd";
const OTHER = "0a1b2c3d-4156-4b60-b120-403538bd66cd";
async function land(from: string, to: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === from) return new Response(null, { status: 302, headers: { location: to } });
    return Object.defineProperty(new Response(`<h1>QA Engineer</h1><p>Job ${ID} 1111111</p>`), "url", { value: url });
  }) as typeof fetch;
  return checkLiveness(from, "QA Engineer");
}

const otherEmployer: Array<[string, string, string]> = [
  ["Lever, same id", `https://jobs.lever.co/acme/${ID}`, `https://jobs.lever.co/other/${ID}`],
  ["Lever, another id", `https://jobs.lever.co/acme/${ID}`, `https://jobs.lever.co/other/${OTHER}`],
  ["Lever across regions", `https://jobs.lever.co/acme/${ID}`, `https://jobs.eu.lever.co/other/${ID}`],
  [
    "Greenhouse",
    "https://boards.greenhouse.io/acme/jobs/1111111",
    "https://job-boards.greenhouse.io/other/jobs/1111111",
  ],
  [
    "a Greenhouse embed",
    "https://boards.greenhouse.io/acme/jobs/1111111",
    "https://boards.greenhouse.io/embed/job_app?for=other&token=1111111",
  ],
  ["Ashby", `https://jobs.ashbyhq.com/acme/${ID}`, `https://jobs.ashbyhq.com/other/${ID}`],
  [
    "SmartRecruiters",
    "https://jobs.smartrecruiters.com/Acme/744000168001709",
    "https://jobs.smartrecruiters.com/Other/744000168001709",
  ],
  ["Rippling", `https://ats.rippling.com/acme/jobs/${ID}`, `https://ats.rippling.com/en-US/other/jobs/${ID}`],
];
for (const [name, from, to] of otherEmployer) {
  test(`a redirect to another employer is closed: ${name}`, async () => {
    const verdict = await land(from, to);
    assert.equal(verdict.live, false, JSON.stringify(verdict));
  });
}

const sameEmployer: Array<[string, string, string]> = [
  ["Lever's apply page", `https://jobs.lever.co/acme/${ID}`, `https://jobs.lever.co/acme/${ID}/apply`],
  [
    "Greenhouse's new host",
    "https://boards.greenhouse.io/acme/jobs/1111111",
    "https://job-boards.greenhouse.io/acme/jobs/1111111",
  ],
  ["a changed capital", `https://jobs.ashbyhq.com/Acme/${ID}`, `https://jobs.ashbyhq.com/acme/${ID}`],
  [
    "Rippling's language folder",
    `https://ats.rippling.com/acme/jobs/${ID}`,
    `https://ats.rippling.com/en-US/acme/jobs/${ID}`,
  ],
  [
    "Workable, which finds a job by its code and corrects the account",
    "https://apply.workable.com/acme/j/0A1B2C3D4E",
    "https://apply.workable.com/acme-inc/j/0A1B2C3D4E",
  ],
];
for (const [name, from, to] of sameEmployer) {
  test(`a redirect within one employer stays confirmed: ${name}`, async () => {
    const verdict = await land(from, to);
    assert.deepEqual([verdict.live, verdict.blocked], [true, undefined], JSON.stringify(verdict));
  });
}

test("bjs expand takes every filter expand_boards does", () => {
  const read = (argv: string[]) => {
    const { flags } = parseArgs(["--companies", "Acme", ...argv]);
    checkFlags("expand", flags);
    return expandInputFromFlags(flags, []);
  };
  assert.equal(read(["--role-breadth", "near"]).role_breadth, "near");
  assert.throws(() => read(["--role-breadth", "wide"]), /--role-breadth must be near or broad/);
  assert.equal(read(["--no-widen"]).widen_roles, false);
  assert.equal(read(["--drop-undated"]).include_undated, false);
  const plain = read([]);
  assert.deepEqual([plain.role_breadth, plain.widen_roles, plain.include_undated], [undefined, undefined, undefined]);
});

test("a sweep page under a size limit carries as many warnings as fit, not the nearest half", () => {
  const view = {
    id: "s",
    status: "running",
    jobs: [],
    cursors: [],
    next_cursor: 0,
    warnings: Array.from({ length: 64 }, (_, i) => `Warning ${String(i).padStart(2, "0")} ${"x".repeat(90)}`),
    meta: { legs: [] },
  } as unknown as SweepView;
  const carried = (max_bytes: number) => {
    const result = sweepResultsStructured(view, { next_step: "", max_bytes }) as { structuredContent: unknown };
    return (result.structuredContent as { warnings: string[] }).warnings.length - 1;
  };
  const counts = Array.from({ length: 12 }, (_, i) => carried(4_000 + i * 250));
  assert.ok(new Set(counts).size >= 8, `counts follow the space available: ${counts.join(", ")}`);
  assert.deepEqual(
    counts,
    [...counts].sort((a, b) => a - b),
  );
});
