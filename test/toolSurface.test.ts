import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../src/mcp/server.js";
import { HIDDEN_TOOLS, advancedToolsEnabled, isHidden } from "../src/mcp/toolSurface.js";
import { resetSweeps } from "../src/core/sweepJobs.js";

/** Budgets, not observations. */
const TOOL_COUNT_MAX = 11;
const TOOLS_LIST_BYTES_MAX = 58_000;
const DESCRIPTION_BYTES_MAX = 3_000;

/** What the audit measured, kept so a regression is legible as one. */
const BASELINE = { tools: 16, bytes: 71_163 };

async function connect() {
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // Listing first arms the client\'s output validation, as a real host does.
  await client.listTools();
  return {
    client,
    close: async () => {
      resetSweeps();
      await Promise.all([client.close(), server.close()]);
    },
  };
}

test("the default listing stays inside its tool count and byte budget", async () => {
  const { client, close } = await connect();
  try {
    const listed = await client.listTools();
    const bytes = Buffer.byteLength(JSON.stringify(listed));

    assert.ok(
      listed.tools.length <= TOOL_COUNT_MAX,
      `${listed.tools.length} tools listed, budget ${TOOL_COUNT_MAX} (audit baseline ${BASELINE.tools})`,
    );
    assert.ok(
      bytes <= TOOLS_LIST_BYTES_MAX,
      `tools/list is ${bytes} bytes, budget ${TOOLS_LIST_BYTES_MAX} (audit baseline ${BASELINE.bytes})`,
    );
    assert.ok(bytes < BASELINE.bytes, "the consolidation must not be undone");

    for (const tool of listed.tools) {
      const size = Buffer.byteLength(tool.description ?? "");
      assert.ok(
        size <= DESCRIPTION_BYTES_MAX,
        `${tool.name} description is ${size} bytes, budget ${DESCRIPTION_BYTES_MAX}`,
      );
    }
  } finally {
    await close();
  }
});

test("the internal legs are absent from the listing", async () => {
  const { client, close } = await connect();
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const hidden of Object.keys(HIDDEN_TOOLS)) {
      assert.ok(!names.includes(hidden), `${hidden} is not offered`);
    }
    // The entry points a caller actually needs stay offered.
    for (const kept of ["plan_search", "find_jobs", "expand_boards", "verify_jobs", "sweep_results", "list_sources"]) {
      assert.ok(names.includes(kept), `${kept} is offered`);
    }
  } finally {
    await close();
  }
});

// The distinction the whole design rests on: hiding is not removing.
test("a hidden tool still answers when called by name", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "refine_search",
      arguments: { previous_input: { roles: ["QA Engineer"] }, directive: "broaden" },
    })) as { isError?: boolean };
    assert.notEqual(result.isError, true, "a hidden tool is callable, not disabled");
  } finally {
    await close();
  }
});

test("every hidden tool states why it is no longer offered", () => {
  for (const [name, reason] of Object.entries(HIDDEN_TOOLS)) {
    assert.ok(reason.length > 30, `${name} explains itself`);
  }
});

test("the advanced flag brings the internal legs back into the listing", async () => {
  const previous = process.env.BJS_ADVANCED_TOOLS;
  process.env.BJS_ADVANCED_TOOLS = "1";
  try {
    assert.equal(advancedToolsEnabled(), true);
    assert.equal(isHidden("vendor_search"), false);
    const { client, close } = await connect();
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const hidden of Object.keys(HIDDEN_TOOLS)) {
        assert.ok(names.includes(hidden), `${hidden} is offered under the advanced flag`);
      }
    } finally {
      await close();
    }
  } finally {
    if (previous === undefined) delete process.env.BJS_ADVANCED_TOOLS;
    else process.env.BJS_ADVANCED_TOOLS = previous;
  }
});

/** Tool-selection fixtures. */
const SELECTION_FIXTURES: Array<{ scenario: string; tool: string }> = [
  { scenario: "delegated: the host has its own web search and wants the queries", tool: "plan_search" },
  { scenario: "server-side: the host has no web search and wants the server to find jobs", tool: "find_jobs" },
  { scenario: "board reach: turn search hits or company names into whole boards", tool: "expand_boards" },
  { scenario: "verification: confirm posting URLs are fresh, open and deduplicated", tool: "verify_jobs" },
  { scenario: "site lookup: find which ATS one company's careers page uses", tool: "scan_site" },
  { scenario: "long search: watch a comprehensive run as it produces results", tool: "sweep_results" },
  { scenario: "polling: read what a run has found so far without rerunning it", tool: "sweep_results" },
  { scenario: "coverage: reason about what is searched and what is not", tool: "list_sources" },
  { scenario: "boards without search: read catalogued boards directly", tool: "catalog_boards" },
  { scenario: "presentation: hand the user something readable", tool: "render_report" },
];

test("every scenario a caller arrives with is served by an offered tool", async () => {
  const { client, close } = await connect();
  try {
    const names = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const { scenario, tool } of SELECTION_FIXTURES) {
      assert.ok(names.has(tool), `${scenario} → ${tool} must stay offered`);
    }
  } finally {
    await close();
  }
});

// A caller starting a long search reaches it through plan_search, which starts the sweep and returns its id — deep_sweep is not needed to get there.
test("a long search is reachable without the tools that were hidden", async () => {
  const { client, close } = await connect();
  try {
    const listed = (await client.listTools()).tools;
    const planSearch = listed.find((t) => t.name === "plan_search")!;
    assert.match(planSearch.description ?? "", /sweep/i, "plan_search says it starts the sweep");
    assert.match(planSearch.description ?? "", /assistant's service/i, "plan_search identifies delegated search");
    assert.match(planSearch.description ?? "", /not your browser/i, "plan_search says it does not drive the browser");
    assert.match(planSearch.description ?? "", /MCP-server sweep/i, "plan_search identifies the sweep origin");
    const sweepResults = listed.find((t) => t.name === "sweep_results")!;
    assert.ok(sweepResults, "and polling it is offered");
  } finally {
    await close();
  }
});

// P2 from review: verifyJobs gained a concurrency input, but a field absent from the public schema cannot be set by any MCP client.
test("verify_jobs exposes its concurrency input", async () => {
  const { client, close } = await connect();
  try {
    const verify = (await client.listTools()).tools.find((t) => t.name === "verify_jobs")!;
    const props = (verify.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    assert.ok("concurrency" in props, `concurrency is reachable, got ${Object.keys(props).join(", ")}`);
  } finally {
    await close();
  }
});

// P2 from review: both tools promised every returned posting was confirmed live, which the unverified_live path deliberately breaks.
test("the descriptions admit that some returned links are unconfirmed", async () => {
  const { client, close } = await connect();
  try {
    const tools = (await client.listTools()).tools;
    for (const name of ["verify_jobs", "find_jobs"]) {
      const description = tools.find((t) => t.name === name)!.description ?? "";
      assert.ok(
        // Either the per-job link_status or the meta list of unverified URLs names which links were not confirmed.
        /link_status|unverified_urls/.test(description),
        `${name} must point at the field that says which links were not checked`,
      );
    }
    assert.ok(
      !/and confirmed still open/.test(tools.find((t) => t.name === "verify_jobs")!.description ?? ""),
      "the unqualified promise is gone",
    );
  } finally {
    await close();
  }
});

// P2 from review: lowercasing was not enough — an unrunnable token still reached the sweep key, and an entirely unrunnable list started an empty background sweep.
test("deep_sweep resolves its sources to runnable slugs", async () => {
  const { client, close } = await connect();
  try {
    const refused = await client.callTool({
      name: "deep_sweep",
      arguments: { roles: ["QA Engineer"], sources: ["career-page"] },
    });
    const payload = (refused.structuredContent ?? {}) as { status?: string; rejection_reason?: string };
    assert.equal(payload.status, "rejected", "an unrunnable list must not start a sweep");
    assert.match(payload.rejection_reason ?? "", /nothing it can sweep/);
    assert.deepEqual((payload as { call_instead?: string[] }).call_instead, ["expand_career_page"]);
  } finally {
    await close();
  }
});

// P1 from review: a mixed list silently became ["greenhouse"], so the caller believed both routes were searched.
test("deep_sweep rejects a partly unrunnable sources list", async () => {
  const { resetRateLimits } = await import("../src/mcp/rateLimit.js");
  resetRateLimits();
  const { client, close } = await connect();
  try {
    const mixed = await client.callTool({
      name: "deep_sweep",
      arguments: { roles: ["QA Engineer"], sources: ["greenhouse", "career-page"] },
    });
    const payload = (mixed.structuredContent ?? {}) as { status?: string; rejection_reason?: string };
    assert.equal(payload.status, "rejected", "a partly unrunnable list must not start a sweep either");
    assert.match(payload.rejection_reason ?? "", /career-page/);
    assert.doesNotMatch(payload.rejection_reason ?? "", /greenhouse/);
  } finally {
    await close();
  }
});
