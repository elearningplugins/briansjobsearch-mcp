import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../src/mcp/index.js";
import { packageVersion } from "../src/version.js";
import { checkRateLimit, resetRateLimits } from "../src/mcp/rateLimit.js";
import { resetSweeps, startSweep } from "../src/core/sweepJobs.js";

test.afterEach(() => {
  resetRateLimits();
  resetSweeps();
});

/**
 * The server layer had no tests at all: every suite here called the core
 * functions directly, so tool registration, the zod schemas and the shapes that
 * actually cross the wire were unproven. A tool that throws on registration, or
 * whose schema rejects its own documented example, fails identically to a tool
 * that does not exist — and only a host would ever have found out.
 *
 * These run the real server over an in-memory transport. No network: every tool
 * exercised here reads the shipped catalog or nothing at all.
 */
/**
 * These tests are about registration invariants — every tool's schemas,
 * annotations and filter vocabulary — so they inspect the whole registered
 * surface, not the shorter default listing. What a client is *offered* is
 * budgeted in toolSurface.test.ts instead.
 */
process.env.BJS_ADVANCED_TOOLS = "1";

async function connect() {
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: () => {
      // Node 20 waits for background work during server.close(), so cancel
      // sweeps before shutdown rather than relying on afterEach to run later.
      resetSweeps();
      return Promise.all([client.close(), server.close()]);
    },
  };
}

/** Every tool answers with one JSON text block; parse it the way a host would. */
async function callJson(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  assert.notEqual(result.isError, true, `${name} returned an error: ${result.content?.[0]?.text}`);
  assert.equal(result.content[0]?.type, "text");
  return JSON.parse(result.content[0]!.text);
}

test("the server registers every tool it documents, catalog_boards included", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "catalog_boards",
      "deep_sweep",
      "discover_bluesky",
      "discover_hacker_news",
      "discover_wellfound",
      "expand_boards",
      "expand_career_page",
      "find_jobs",
      "list_sources",
      "plan_search",
      "refine_search",
      "render_report",
      "scan_site",
      "sweep_results",
      "vendor_search",
      "verify_jobs",
    ]);
  } finally {
    await close();
  }
});

test("every tool advertises outputSchema for structured results", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 16, "every tool is registered; six of them are hidden from the default listing");
    for (const tool of tools) {
      assert.ok(tool.outputSchema, `${tool.name} should declare outputSchema`);
    }
  } finally {
    await close();
  }
});

test("core pipeline tools advertise outputSchema for structured results", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    for (const name of ["plan_search", "expand_boards", "verify_jobs", "catalog_boards"]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool?.outputSchema, `${name} should declare outputSchema`);
    }
  } finally {
    await close();
  }
});

test("catalog_boards takes no title parameter, however a caller phrases it", async () => {
  // The contract that keeps role matching where the postings are. If a title
  // ever becomes accepted here it will silently filter company names instead.
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "catalog_boards")?.inputSchema as {
      properties: Record<string, unknown>;
    };
    const properties = Object.keys(schema.properties).sort();
    assert.deepEqual(properties, [
      "allow_unfiltered",
      "company",
      "country",
      "include_unclassified",
      "industry",
      "limit",
      "offset",
      "sources",
    ]);
  } finally {
    await close();
  }
});

test("catalog_boards returns boards expand_boards can take, and says how big the slice is", async () => {
  const { client, close } = await connect();
  try {
    const page = await callJson(client, "catalog_boards", {
      sources: ["ashby"],
      country: "united states",
      industry: "computer software",
      limit: 5,
      offset: 450,
    });
    assert.equal(page.boards.length, 5);
    assert.ok(page.total > 500, `expected a slice of several hundred, got ${page.total}`);
    assert.equal(page.next_offset, 455);
    assert.equal(page.complete, false);
    for (const board of page.boards) {
      assert.equal(board.source, "ashby");
      assert.equal(typeof board.token, "string");
      assert.deepEqual(Object.keys(board).sort(), ["source", "token"], "boards must be BoardRefs and nothing else");
    }
    assert.ok(page.warnings.some((w: string) => w.includes(String(page.total))));
    assert.match(page.next_step, /expand_boards/);
  } finally {
    await close();
  }
});

test("catalog_boards refuses to page a whole platform without the opt-in", async () => {
  const { client, close } = await connect();
  try {
    const guarded = await callJson(client, "catalog_boards", { sources: ["ashby"], limit: 5 });
    assert.equal(guarded.next_offset, null);
    assert.ok(guarded.warnings.some((w: string) => /industry/i.test(w)));

    const opted = await callJson(client, "catalog_boards", { sources: ["ashby"], limit: 5, allow_unfiltered: true });
    assert.equal(opted.next_offset, 5);
  } finally {
    await close();
  }
});

test("catalog_boards looks a company up by name and hands back a career URL", async () => {
  const { client, close } = await connect();
  try {
    const hit = await callJson(client, "catalog_boards", { company: "Embrace Software Inc.", sources: ["zoho"] });
    assert.deepEqual(hit.boards, [{ source: "zoho", token: "embracesoftwareinc" }]);
    assert.equal(hit.rows[0].career_url, "https://embracesoftwareinc.zohorecruit.com/jobs/Careers");

    // A miss is answered with the way in that still works, not an error.
    const miss = await callJson(client, "catalog_boards", { company: "No Such Company Ltd" });
    assert.deepEqual(miss.boards, []);
    assert.ok(miss.warnings.some((w: string) => /expand_boards/.test(w)));
  } finally {
    await close();
  }
});

/**
 * A caller asking for more than a page gets a page, not an error. The schema
 * used to reject any limit above 200, which made "read the whole slice"
 * unexpressible over MCP — and this tool exists to find every relevant posting,
 * so an unreachable remainder is a wrong answer, not a protected resource.
 * `limit: 0` asks for all of it.
 */
test("a caller can ask for the whole slice, and 0 means no limit", async () => {
  const { client, close } = await connect();
  try {
    const big = await callJson(client, "catalog_boards", { sources: ["ashby"], limit: 100000 });
    assert.ok(big.boards.length > 0, "an oversized limit pages rather than erroring");
    assert.ok(big.boards.length <= big.total);

    const all = await callJson(client, "catalog_boards", { sources: ["ashby"], limit: 0 });
    assert.equal(all.boards.length, all.total, "limit 0 must serve every board in the slice");
    assert.ok(
      all.boards.length > big.boards.length,
      `no limit must reach further than a page — got ${all.boards.length} vs ${big.boards.length}`,
    );
  } finally {
    await close();
  }
});

test("a deep sweep does not widen titles behind the caller's back", async () => {
  // vendor_search widens by default because each widened title is one cheap
  // request. A sweep is the opposite: widening multiplies what counts as a
  // match across a hundred thousand boards, so it stays off unless asked for.
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "deep_sweep")!.inputSchema as { properties: Record<string, { description?: string }> };
    assert.match(schema.properties.widen_roles!.description ?? "", /default false/i);
  } finally {
    await close();
  }
});

test("the server's instructions tell a host the catalog sweep starts with plan_search", async () => {
  const { client, close } = await connect();
  try {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /plan_search starts a full catalog sweep/i);
    assert.match(instructions, /sweep_results/i);
  } finally {
    await close();
  }
});

test("plan_search and list_sources still answer over the wire", async () => {
  // Cheap end-to-end proof that the tools around the new one still register and
  // serialise — neither touches the network.
  const { client, close } = await connect();
  try {
    const plan = await callJson(client, "plan_search", { roles: ["QA Engineer"], full_sweep: false });
    assert.ok(Array.isArray(plan.searches) && plan.searches.length > 0);
    assert.equal(plan.full_sweep, false);
    const sources = await callJson(client, "list_sources", {});
    assert.ok(Array.isArray(sources.sources) && sources.sources.length > 0);
  } finally {
    await close();
  }
});

test("plan_search with use_catalog false is search-only and starts no sweep", async () => {
  const { client, close } = await connect();
  try {
    const plan = await callJson(client, "plan_search", { roles: ["QA Engineer"], use_catalog: false });
    assert.equal(plan.full_sweep, false);
    assert.equal(plan.sweep_id, undefined);
  } finally {
    await close();
  }
});

/**
 * A warning that names a flag the schema does not accept is worse than no
 * warning: it tells the caller a third of the catalog is reachable and then
 * silently drops the key on the way in. `include_unclassified` was implemented
 * in the core, documented in the warning, and never exposed here — so over MCP
 * it could not be passed at all, and an industry or country filter excluded
 * ~5,770 boards with no way to get them back.
 */
test("catalog_boards accepts include_unclassified, the flag its own warning names", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "catalog_boards")!.inputSchema as {
      properties: Record<string, unknown>;
    };
    assert.ok(
      "include_unclassified" in schema.properties,
      "the warning tells callers to pass include_unclassified, so the schema must accept it",
    );

    const filtered = await callJson(client, "catalog_boards", {
      sources: ["greenhouse"],
      country: "united states",
      industry: "computer software",
      limit: 1,
    });
    const widened = await callJson(client, "catalog_boards", {
      sources: ["greenhouse"],
      country: "united states",
      industry: "computer software",
      limit: 1,
      include_unclassified: true,
    });

    assert.ok(
      widened.total > filtered.total,
      `include_unclassified must widen the slice, got ${widened.total} vs ${filtered.total}`,
    );
    // And the advice must stop being given once it has been taken.
    assert.ok(
      !widened.warnings.some((w: string) => w.includes("include_unclassified")),
      "the exclusion warning must not repeat once the flag is set",
    );
  } finally {
    await close();
  }
});

/**
 * catalog_boards exists to hand its `boards` array to expand_boards — its own
 * `next_step` says so, and so do the server instructions. But expand_boards
 * never declared `boards` in its schema, so the key was stripped on the way in
 * and the catalog leg of the documented flow was unreachable over MCP: the
 * caller followed the instruction exactly and got "No board could be identified
 * from those URLs". The core has accepted `boards` all along
 * (ExpandBoardsInput.boards), and the handler passes `args` through untouched,
 * so only the schema was missing. Same defect as include_unclassified, one seam
 * over.
 */
test("expand_boards accepts the boards array catalog_boards tells callers to pass", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "expand_boards")!.inputSchema as {
      properties: Record<string, { type?: string; items?: { properties?: Record<string, unknown> } }>;
    };
    assert.ok(
      "boards" in schema.properties,
      "catalog_boards' next_step tells callers to pass `boards` to expand_boards, so it must be accepted",
    );

    // And it must accept the exact shape catalog_boards emits, not some other one.
    const page = await callJson(client, "catalog_boards", { sources: ["greenhouse"], limit: 1 });
    const item = schema.properties.boards?.items?.properties ?? {};
    for (const key of Object.keys(page.boards[0])) {
      assert.ok(key in item, `catalog_boards emits \`${key}\`, which expand_boards' boards schema must accept`);
    }
  } finally {
    await close();
  }
});

test("sweep_results unknown id returns isError", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({ name: "sweep_results", arguments: { sweep_id: "nope" } })) as {
      isError?: boolean;
    };
    assert.equal(result.isError, true);
  } finally {
    await close();
  }
});

test("every tool advertises MCP annotations", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      assert.ok(tool.annotations, `${tool.name} is missing annotations`);
      assert.notEqual(tool.annotations?.readOnlyHint, undefined, `${tool.name} missing readOnlyHint`);
    }
  } finally {
    await close();
  }
});

test("list_sources schema rejects unknown properties", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "list_sources")?.inputSchema as {
      additionalProperties?: boolean;
    };
    assert.equal(schema.additionalProperties, false);
  } finally {
    await close();
  }
});

test("package version matches semver", () => {
  assert.match(packageVersion(), /^\d+\.\d+\.\d+$/);
});

/**
 * The filters a caller can apply must exist on every tool that returns jobs.
 *
 * This branch keeps rediscovering the same defect from a new angle: a capability
 * lands in the core, reaches one tool's schema, and the others quietly cannot
 * express it. `include_unclassified` and `boards` were the original bugs.
 * `keywords` and `role_breadth` repeated it a day later, and `remote` was on
 * find_jobs and expand_boards but not deep_sweep — so a sweep for remote work
 * had nowhere to put the word.
 *
 * Asserting the union rather than each field means the next filter added to one
 * tool fails here until it is added to the rest.
 */
test("every job-returning tool can express the same filters", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const props = (name: string) =>
      Object.keys((tools.find((t) => t.name === name)?.inputSchema as { properties?: object })?.properties ?? {});

    for (const tool of ["find_jobs", "deep_sweep", "expand_boards"]) {
      const keys = props(tool);
      for (const filter of ["roles", "freshness_hours", "remote", "role_breadth"]) {
        assert.ok(keys.includes(filter), `${tool} cannot express ${filter}`);
      }
    }

    // widen_roles decides how much a role means, so anything taking roles needs it.
    for (const tool of ["deep_sweep", "expand_boards", "vendor_search"]) {
      assert.ok(props(tool).includes("widen_roles"), `${tool} cannot turn widening off`);
    }
  } finally {
    await close();
  }
});

test("render_report writes HTML and respects open: false", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "render_report",
      arguments: {
        jobs: [{ title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1" }],
        title: "Test report",
        open: false,
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.notEqual(result.isError, true);
    const body = JSON.parse(result.content[0]!.text);
    assert.ok(body.path);
    assert.equal(body.opened, false);
  } finally {
    await close();
  }
});

test("refine_search returns adjusted find_jobs input", async () => {
  const { client, close } = await connect();
  try {
    const previous = { roles: ["QA Engineer"], freshness_hours: 24, sources: ["greenhouse"] };
    const refined = await callJson(client, "refine_search", {
      previous_input: previous,
      directive: "broaden",
    });
    assert.ok(refined.input);
    assert.ok(Array.isArray(refined.changes) && refined.changes.length > 0);
    assert.match(refined.next_step, /find_jobs/);
  } finally {
    await close();
  }
});

test("deep_sweep reports rate limits over the wire", async () => {
  const { client, close } = await connect();
  try {
    checkRateLimit("deep_sweep");
    const args = { roles: ["QA Engineer"], sources: ["greenhouse"], widen_roles: false };
    const result = (await client.callTool({ name: "deep_sweep", arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /Rate limit exceeded/);
  } finally {
    await close();
  }
});

test("server version in initialize matches package.json", async () => {
  const { client, close } = await connect();
  try {
    const ver = await client.getServerVersion();
    assert.equal(ver?.version, packageVersion());
    assert.equal(ver?.name, "briansjobsearch-mcp");
  } finally {
    await close();
  }
});

test("render_report rejects paths outside the report sandbox", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "render_report",
      arguments: {
        jobs: [{ title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1" }],
        path: "../../../etc/passwd",
        open: false,
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /render_report failed/);
  } finally {
    await close();
  }
});

test("deep_sweep rejects blank roles", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "deep_sweep",
      arguments: { roles: ["   "], sources: ["greenhouse"], widen_roles: false },
    })) as { content: Array<{ text: string }> };
    const body = JSON.parse(result.content[0]!.text);
    assert.equal(body.status, "rejected");
    assert.match(body.rejection_reason, /No roles were provided/);
  } finally {
    await close();
  }
});

test("sweep_results without a started sweep returns isError", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "sweep_results",
      arguments: { sweep_id: "00000000-0000-4000-8000-000000000000" },
    })) as { isError?: boolean };
    assert.equal(result.isError, true);
  } finally {
    await close();
  }
});

// --- A report must not be built from an unfinished sweep --------------------
// A sweep of the full catalog takes about an hour. Rendering at a quarter of it
// produces a page indistinguishable from a complete one: same layout, same
// confident list, no hint that three quarters of the catalog went unread. The
// user asking for an early report is a good reason to do it anyway; being
// partway through polling is not, so it is refused unless asked for.

/** A sweep that starts, reports partial progress, and never finishes. */
function startStalledSweep(boards_read = 24_400, slice_total = 93_308) {
  return startSweep(
    { roles: ["QA Engineer"], freshness_hours: 72 } as never,
    async ({ onProgress }) => {
      onProgress({ boards_read, slice_total, jobs: 0 });
      return await new Promise(() => {});
    },
  );
}

const ONE_JOB = [{ title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1" }];

test("render_report refuses to render while a sweep is still running", async () => {
  const { client, close } = await connect();
  try {
    const sweep = startStalledSweep();
    const result = (await client.callTool({
      name: "render_report",
      // Declared as this sweep's jobs, which is what the guard is for.
      arguments: { jobs: ONE_JOB, title: "Partial", open: false, sweep_id: sweep.id },
    })) as { isError?: boolean; content: Array<{ text: string }> };

    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /still running/);
    assert.match(result.content[0]!.text, /24400 of 93308/);
    assert.match(result.content[0]!.text, /26%/, "the refusal states the coverage");
    assert.match(result.content[0]!.text, /allow_partial/, "and how to proceed when asked to");
  } finally {
    await close();
  }
});

test("allow_partial renders, and stamps the coverage on the page", async () => {
  const { client, close } = await connect();
  try {
    const sweep = startStalledSweep();
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB, title: "Partial", open: false, allow_partial: true, sweep_id: sweep.id,
    });
    assert.ok(body.path);
    const html = readFileSync(body.path, "utf8");
    assert.match(html, /Partial results/);
    assert.match(html, /24400 of 93308 boards \(26%\)/);
  } finally {
    await close();
  }
});

test("a finished sweep leaves render_report alone, and stamps nothing", async () => {
  const { client, close } = await connect();
  try {
    // No sweep at all is the same case as a sweep that has finished: nothing is
    // running, so there is nothing to warn about and nothing to stamp.
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB, title: "Complete", open: false,
    });
    const html = readFileSync(body.path, "utf8");
    assert.doesNotMatch(html, /Partial results/);
  } finally {
    await close();
  }
});

test("sweep_results tells the caller not to report a running sweep", async () => {
  const { client, close } = await connect();
  try {
    const handle = startStalledSweep();
    const view = await callJson(client, "sweep_results", { sweep_id: handle.id });
    assert.match(view.next_step, /PARTIAL/);
    assert.match(view.next_step, /do not call render_report yet/);
    assert.match(view.next_step, /allow_partial/);
  } finally {
    await close();
  }
});

/**
 * Ownership used to come from session-global state — the first running sweep,
 * whatever it was searching for. A verified search with no connection to it
 * could not be rendered at all, and allow_partial got past that by stamping the
 * page with that sweep's coverage: numbers describing a search the reader never
 * made, which is worse than none.
 */
test("an unrelated search renders while a sweep runs, and borrows none of its coverage", async () => {
  const { client, close } = await connect();
  try {
    startStalledSweep();
    // No sweep_id: these jobs are not that sweep's, and nothing here can know
    // what coverage they had.
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB, title: "Unrelated", open: false,
    });
    assert.ok(body.path, "renders rather than being refused");
    const html = readFileSync(body.path, "utf8");
    assert.doesNotMatch(html, /24400 of 93308/, "does not borrow the running sweep's numbers");
    assert.doesNotMatch(html, /Partial results/, "and claims no coverage of its own");
  } finally {
    await close();
  }
});

test("naming a sweep that has finished stamps nothing and refuses nothing", async () => {
  const { client, close } = await connect();
  try {
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB, title: "Done", open: false, sweep_id: "no-such-sweep",
    });
    assert.ok(body.path);
    assert.doesNotMatch(readFileSync(body.path, "utf8"), /Partial results/);
  } finally {
    await close();
  }
});
