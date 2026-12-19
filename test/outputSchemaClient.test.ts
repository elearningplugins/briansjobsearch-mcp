import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../src/mcp/server.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { resetSweeps } from "../src/core/sweepJobs.js";
import { urlOf } from "./helpers/urlOf.js";

/** Launch QA finding 1: the SDK client validates replies against the listed schema once it has called listTools, so every schema is tested the way a host applies it. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetRateLimits();
  resetSweeps();
  delete process.env.BJS_ADVANCED_TOOLS;
});

async function connect() {
  const server = createServer();
  const client = new Client({ name: "strict-host", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  // Listing first is what arms the client's output validation.
  const { tools } = await client.listTools();
  return { client, tools, close: () => Promise.all([client.close(), server.close()]) };
}

/** Every place a JSON schema forbids undeclared fields. */
function closedObjects(schema: unknown, path = "$"): string[] {
  if (!schema || typeof schema !== "object") return [];
  const own = (schema as { additionalProperties?: unknown }).additionalProperties === false ? [path] : [];
  return own.concat(Object.entries(schema).flatMap(([key, value]) => closedObjects(value, `${path}.${key}`)));
}

test("no tool publishes an output schema that forbids undeclared fields", async () => {
  process.env.BJS_ADVANCED_TOOLS = "1";
  const { tools, close } = await connect();
  try {
    assert.equal(tools.length, 17);
    const closed = tools.flatMap((tool) => closedObjects(tool.outputSchema, tool.name));
    assert.deepEqual(closed, []);
  } finally {
    await close();
  }
});

test("a validating client accepts find_jobs with the index and catalog legs populated", async () => {
  const now = new Date(Date.now() - 3_600_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/sr-jobs/search")) {
      return Response.json({
        totalFound: 1,
        content: [
          {
            name: "QA Engineer",
            applyUrl: "https://jobs.smartrecruiters.com/Acme/744000000000001-qa-engineer",
            company: { identifier: "Acme", name: "Acme" },
            location: { city: "Austin", region: "TX", country: "us" },
            releasedDate: now,
          },
        ],
      });
    }
    const board = url.match(/boards-api\.greenhouse\.io\/v1\/boards\/([^/]+)\/jobs(?:\?|$)/)?.[1];
    if (board) {
      return Response.json({
        jobs: [
          {
            id: 1234567,
            title: "QA Engineer",
            company_name: board,
            absolute_url: `https://job-boards.greenhouse.io/${board}/jobs/1234567`,
            location: { name: "Austin, TX" },
            first_published: now,
          },
        ],
      });
    }
    if (url.includes("greenhouse.io") || url.includes("smartrecruiters.com")) {
      return new Response("<h1>QA Engineer</h1> Apply now");
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;

  const { client, close } = await connect();
  try {
    const result = await client.callTool({
      name: "find_jobs",
      arguments: { roles: ["QA Engineer"], sources: ["greenhouse", "smartrecruiters"], freshness_hours: 24, limit: 2 },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const { jobs, meta } = result.structuredContent as {
      jobs: unknown[];
      meta: { vendor?: { matched?: number }; catalog?: { boards_answered?: number } };
    };
    assert.ok(jobs.length > 0);
    // The fields the closed schema rejected, so this test cannot pass by leaving them out.
    assert.equal(typeof meta.vendor?.matched, "number");
    assert.equal(typeof meta.catalog?.boards_answered, "number");
  } finally {
    await close();
  }
});
