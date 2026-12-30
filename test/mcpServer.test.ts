import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { z } from "zod";
import { createServer, MAX_TOOL_INPUT_ELEMENTS } from "../src/mcp/server.js";
import {
  catalogBoardsOutputSchema,
  listSourcesOutputSchema,
  planSearchOutputSchema,
  refineSearchOutputSchema,
  renderReportOutputSchema,
  sweepResultsOutputSchema,
  cancelSweepOutputSchema,
} from "../src/mcp/outputSchemas.js";
import { packageVersion } from "../src/version.js";
import { rec, text } from "../src/core/json.js";
import { checkRateLimit, resetRateLimits } from "../src/mcp/rateLimit.js";
import { cancelSweep, listSweeps, resetSweeps, startSweep } from "../src/core/sweepJobs.js";

/** Waits for a stubbed sweep to leave "running". */
async function settled(id: string): Promise<void> {
  for (let i = 0; i < 50 && listSweeps().find((v) => v.id === id)?.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}
import { SOURCES } from "../src/core/sources.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";

test.afterEach(() => {
  resetRateLimits();
  resetSweeps();
});

/** The server layer had no tests at all: every suite here called the core functions directly, so tool registration, the zod schemas and the shapes that actually cross the wire were unproven. */
/** These assert registration invariants, so they inspect the whole surface rather than the default listing. */
process.env.BJS_ADVANCED_TOOLS = "1";

async function connect() {
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // Listing first arms the client\'s output validation, as a real host does.
  await client.listTools();
  return {
    client,
    close: () => {
      // Node 20 waits for background work during server.close(), so cancel sweeps before shutdown rather than relying on afterEach to run later.
      resetSweeps();
      return Promise.all([client.close(), server.close()]);
    },
  };
}

/** The output schema each tool declares, so a reply is typed by what the server promised rather than by a cast. */
const OUTPUT = {
  catalog_boards: catalogBoardsOutputSchema,
  list_sources: listSourcesOutputSchema,
  plan_search: planSearchOutputSchema,
  refine_search: refineSearchOutputSchema,
  render_report: renderReportOutputSchema,
  sweep_results: sweepResultsOutputSchema,
  cancel_sweep: cancelSweepOutputSchema,
};

/** Every tool answers with one JSON text block; parse it the way a host would, and check it against the tool's own output schema. */
async function callJson<N extends keyof typeof OUTPUT>(client: Client, name: N, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  assert.notEqual(result.isError, true, `${name} returned an error: ${result.content?.[0]?.text}`);
  assert.equal(result.content[0]?.type, "text");
  return z.object(OUTPUT[name]).passthrough().parse(JSON.parse(result.content[0]!.text)) as unknown as z.infer<
    z.ZodObject<(typeof OUTPUT)[N]>
  >;
}

test("the server registers every tool it documents, catalog_boards included", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "cancel_sweep",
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
    assert.equal(tools.length, 17, "every tool is registered; seven of them are hidden from the default listing");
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
  // The contract that keeps role matching where the postings are.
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
    assert.ok((page.warnings ?? []).some((w) => w.includes(String(page.total))));
    assert.match(page.next_step ?? "", /expand_boards/);
  } finally {
    await close();
  }
});

test("catalog_boards refuses to page a whole platform without the opt-in", async () => {
  const { client, close } = await connect();
  try {
    const guarded = await callJson(client, "catalog_boards", { sources: ["ashby"], limit: 5 });
    assert.equal(guarded.next_offset, null);
    assert.ok((guarded.warnings ?? []).some((w) => /industry/i.test(w)));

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
    assert.equal(hit.rows?.[0]?.career_url, "https://embracesoftwareinc.zohorecruit.com/jobs/Careers");

    // A miss is answered with the way in that still works, not an error.
    const miss = await callJson(client, "catalog_boards", { company: "No Such Company Ltd" });
    assert.deepEqual(miss.boards, []);
    assert.ok((miss.warnings ?? []).some((w) => /expand_boards/.test(w)));
  } finally {
    await close();
  }
});

/** A caller asking for more than a page gets a page, not an error. */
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
  // vendor_search widens by default because each widened title is one cheap request.
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "deep_sweep")!.inputSchema as {
      properties: Record<string, { description?: string }>;
    };
    assert.match(schema.properties.widen_roles!.description ?? "", /default false/i);
  } finally {
    await close();
  }
});

test("the server's instructions leave the catalog sweep to the user, start it when asked, and say how to stop it", async () => {
  const { client, close } = await connect();
  try {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /full catalog sweep is the user's call/i);
    assert.match(
      instructions,
      /ask for a full sweep, or for every job or as many as possible, call plan_search with full_sweep: true straight away/,
    );
    assert.match(instructions, /full_sweep: true/);
    assert.match(instructions, /cancel_sweep/);
    assert.match(instructions, /sweep_results/i);
    assert.match(instructions, /assistant's service/i);
    assert.match(instructions, /not your browser/i);
    assert.match(instructions, /MCP-server sweep/i);
  } finally {
    await close();
  }
});

test("every full-sweep entry point distinguishes delegated search from server-side requests", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    for (const name of ["plan_search", "deep_sweep"]) {
      const description = tools.find((tool) => tool.name === name)!.description ?? "";
      assert.match(description, /assistant's service/i, `${name} identifies the delegated search path`);
      assert.match(description, /not your browser/i, `${name} says the sweep does not drive the browser`);
      assert.match(description, /MCP-server sweep/i, `${name} identifies where sweep requests originate`);
    }
  } finally {
    await close();
  }
});

test("expand_boards reports the current dated and undated source counts", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    const expand = tools.find((tool) => tool.name === "expand_boards")!.inputSchema as {
      properties: Record<string, { description?: string }>;
    };
    const undated = SOURCES.filter((source) => !source.structured).length;
    assert.match(
      expand.properties.include_undated!.description ?? "",
      new RegExp(`${undated} of the ${SOURCES.length}`),
    );
  } finally {
    await close();
  }
});

test("plan_search and list_sources still answer over the wire", async () => {
  // Cheap end-to-end proof that the tools around the new one still register and serialise — neither touches the network.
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

/** A warning that names a flag the schema does not accept is worse than no warning: it tells the caller a third of the catalog is reachable and then silently drops the key on the way in. */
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
      !(widened.warnings ?? []).some((w) => w.includes("include_unclassified")),
      "the exclusion warning must not repeat once the flag is set",
    );
  } finally {
    await close();
  }
});

/** catalog_boards exists to hand its `boards` array to expand_boards — its own `next_step` says so, and so do the server instructions. */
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

/** The filters a caller can apply must exist on every tool that returns jobs. */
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
    const body = z.object(renderReportOutputSchema).parse(JSON.parse(result.content[0]!.text));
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
    const ver = client.getServerVersion();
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
    const body = rec(JSON.parse(result.content[0]!.text));
    assert.equal(body.status, "rejected");
    assert.match(text(body.rejection_reason), /No roles were provided/);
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

// A sweep of the full catalog takes about an hour.

/** A sweep that starts, reports partial progress, and never finishes. */
function startStalledSweep(boards_read = 24_400, slice_total = 93_308) {
  return startSweep({ roles: ["QA Engineer"], freshness_hours: 72 } as never, async ({ onProgress }) => {
    onProgress({ boards_read, slice_total, jobs: 0 });
    return new Promise(() => {});
  });
}

// Confirmed, so the coverage section below speaks only to the sweep's state, not to an unchecked link.
const ONE_JOB = [{ title: "QA", company: "Acme", apply_url: "https://example.com/jobs/1", link_status: "confirmed" }];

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
      jobs: ONE_JOB,
      title: "Partial",
      open: false,
      allow_partial: true,
      sweep_id: sweep.id,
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
    // No sweep at all is the same case as a sweep that has finished: nothing is running, so there is nothing to warn about and nothing to stamp.
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB,
      title: "Complete",
      open: false,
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

/** Ownership used to come from session-global state — the first running sweep, whatever it was searching for. */
test("an unrelated search renders while a sweep runs, and borrows none of its coverage", async () => {
  const { client, close } = await connect();
  try {
    startStalledSweep();
    // No sweep_id: these jobs are not that sweep's, and nothing here can know what coverage they had.
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB,
      title: "Unrelated",
      open: false,
    });
    assert.ok(body.path, "renders rather than being refused");
    const html = readFileSync(body.path, "utf8");
    assert.doesNotMatch(html, /24400 of 93308/, "does not borrow the running sweep's numbers");
    assert.doesNotMatch(html, /Partial results/, "and claims no coverage of its own");
  } finally {
    await close();
  }
});

test("naming a sweep this server never ran is refused, not treated as a finished one", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({
      name: "render_report",
      arguments: { jobs: ONE_JOB, title: "Done", open: false, sweep_id: "no-such-sweep" },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /no-such-sweep/);
    assert.match(result.content[0]!.text, /omit sweep_id/, "and says how to render without one");
  } finally {
    await close();
  }
});

/** A sweep that runs to an end the caller chooses: every leg complete, one leg capped or failed, or the run itself failing. */
async function finishSweep(end: "complete" | "capped" | "failed") {
  const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 72 } as never, async ({ onProgress, onLeg }) => {
    onProgress({ boards_read: 900, slice_total: 1000, jobs: 0 });
    onLeg?.(
      "catalog",
      "ATS catalog",
      end === "capped" ? { state: "capped", detail: "100 boards failed to answer" } : { state: "complete" },
    );
    if (end === "failed") throw new Error("catalog download failed");
    return { boards_read: 900, slice_total: 1000 };
  });
  for (let i = 0; i < 50 && listSweeps().find((v) => v.id === handle.id)?.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return handle;
}

test("a sweep that finished cleanly stamps nothing on the report", async () => {
  const { client, close } = await connect();
  try {
    const sweep = await finishSweep("complete");
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB,
      title: "Done",
      open: false,
      sweep_id: sweep.id,
    });
    assert.doesNotMatch(readFileSync(body.path, "utf8"), /id="coverage"/);
  } finally {
    await close();
  }
});

/** End-to-end test bug 1: an 11 MB render_report call closed the connection, so a finished sweep renders from its own jobs without the caller resending them. */
test("render_report with only a sweep_id renders that sweep's jobs at its window", async () => {
  const { client, close } = await connect();
  try {
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 168 } as never, async ({ onJob, onLeg }) => {
      for (let i = 0; i < 3; i++) {
        onJob({
          id: `j${i}`,
          title: `QA Engineer ${i}`,
          company: "Acme",
          location: "",
          remote: false,
          posted_at: null,
          freshness_confidence: "low",
          source: "greenhouse",
          apply_url: `https://job-boards.greenhouse.io/acme/jobs/${1000 + i}`,
          snippet: "",
          salary: null,
        } as never);
      }
      onLeg?.("catalog", "ATS catalog", { state: "complete" });
      return { boards_read: 1, slice_total: 1 };
    });
    for (let i = 0; i < 50 && listSweeps().find((v) => v.id === handle.id)?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const body = await callJson(client, "render_report", { sweep_id: handle.id, title: "QA", open: false });
    assert.equal(body.jobs, 3);
    const html = readFileSync(body.path, "utf8");
    for (let i = 0; i < 3; i++) assert.match(html, new RegExp(`QA Engineer ${i}`));
    assert.match(html, /<option value="168" selected/, "opens on the sweep's own week, not 24 hours");
  } finally {
    await close();
  }
});

/** A tester's sweep left 5,701 boards unread and 487 part-read, and the cut-off warnings could not say which. */
test("render_report saves a finished sweep's skipped boards as a CSV beside the report; sweep_results never writes or sends the list", async () => {
  const { client, close } = await connect();
  try {
    const listed = await client.listTools();
    const poll = listed.tools.find((t) => t.name === "sweep_results")!;
    assert.equal(poll.annotations?.readOnlyHint, true);
    assert.equal("export_skipped" in (poll.inputSchema.properties ?? {}), false, "polling stays read-only");
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 24 } as never, async ({ onLeg }) => {
      onLeg?.("catalog", "ATS catalog", { state: "complete" });
      return {
        boards_read: 3,
        slice_total: 3,
        skipped_boards: [
          { source: "gohire", token: "FiVs9w8z", reason: "rate_limited" as const },
          { source: "greenhouse", token: "acme", reason: "partial" as const },
        ],
      };
    });
    await settled(handle.id);
    const polled = await callJson(client, "sweep_results", { sweep_id: handle.id });
    assert.equal(polled.meta.boards_skipped, 2);
    assert.equal("skipped_boards" in polled, false, "the list itself stays out of a poll");
    assert.equal("skipped_boards_file" in polled, false);
    assert.match(polled.next_step, /render_report/);
    const report = await callJson(client, "render_report", { sweep_id: handle.id, title: "QA", open: false });
    assert.ok(report.skipped_boards_file?.endsWith(".csv"), String(report.skipped_boards_file));
    const csv = readFileSync(report.skipped_boards_file!, "utf8").trimEnd().split("\n");
    assert.equal(csv[0], "platform,token,company,board_url,reason");
    assert.equal(csv.length, 3);
    assert.match(report.note, /2 board\(s\) with no full read/);
    assert.match(
      report.note,
      /Give the user this CSV's path too/,
      "the agent is told to pass the list on, not only the report",
    );
  } finally {
    await close();
  }
});

test("a report written to a nested path gets its skipped-boards CSV in the same folder", async () => {
  const { client, close } = await connect();
  try {
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 24 } as never, async ({ onLeg }) => {
      onLeg?.("catalog", "ATS catalog", { state: "complete" });
      return {
        boards_read: 1,
        slice_total: 1,
        skipped_boards: [{ source: "oracle", token: "acme", reason: "unconfirmed_host" as const }],
      };
    });
    await settled(handle.id);
    const report = await callJson(client, "render_report", {
      sweep_id: handle.id,
      path: `nested-${handle.id}/rejected.html`,
      open: false,
    });
    assert.equal(dirname(report.skipped_boards_file!), dirname(report.path));
  } finally {
    await close();
  }
});

test("a cancelled sweep's export lists what it knew, and says the boards it never reached are not in it", async () => {
  const { client, close } = await connect();
  try {
    const handle = startSweep(
      { roles: ["QA Engineer"], freshness_hours: 24 } as never,
      async ({ onSkipped, signal }) => {
        onSkipped?.(() => [
          { source: "gohire", token: "FiVs9w8z", reason: "rate_limited" as const },
          { source: "gohire", token: "KxTUyvz0", reason: "rate_limited" as const },
        ]);
        await new Promise((resolve) => signal?.addEventListener("abort", resolve));
        return { boards_read: 4, slice_total: 100 };
      },
    );
    await new Promise((r) => setTimeout(r, 5));
    cancelSweep(handle.id);
    const report = await callJson(client, "render_report", { sweep_id: handle.id, title: "QA", open: false });
    assert.equal(readFileSync(report.skipped_boards_file!, "utf8").trimEnd().split("\n").length, 3);
    assert.match(report.note, /cancelled/);
    assert.doesNotMatch(report.note, /read every board/);
  } finally {
    await close();
  }
});

test("a sweep that failed before listing its skipped boards says the list is unavailable, never that nothing was skipped", async () => {
  const { client, close } = await connect();
  try {
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 24 } as never, async () => {
      throw new Error("boom");
    });
    await settled(handle.id);
    const report = await callJson(client, "render_report", { jobs: ONE_JOB, sweep_id: handle.id, open: false });
    assert.equal("skipped_boards_file" in report, false);
    assert.match(report.note, /no list of skipped boards/i);
  } finally {
    await close();
  }
});

test("render_report with neither jobs nor a sweep_id says what it needs", async () => {
  const { client, close } = await connect();
  try {
    const result = (await client.callTool({ name: "render_report", arguments: { open: false } })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /jobs.*sweep_id|sweep_id.*jobs/);
  } finally {
    await close();
  }
});

test("a sweep that ended with a capped leg says so on the report", async () => {
  const { client, close } = await connect();
  try {
    const sweep = await finishSweep("capped");
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB,
      title: "Gaps",
      open: false,
      sweep_id: sweep.id,
    });
    const html = readFileSync(body.path, "utf8");
    assert.match(html, /id="coverage"/);
    assert.match(html, /ATS catalog/);
    assert.match(html, /100 boards failed to answer/);
  } finally {
    await close();
  }
});

test("a sweep that failed says so on the report", async () => {
  const { client, close } = await connect();
  try {
    const sweep = await finishSweep("failed");
    const body = await callJson(client, "render_report", {
      jobs: ONE_JOB,
      title: "Failed",
      open: false,
      sweep_id: sweep.id,
    });
    const html = readFileSync(body.path, "utf8");
    assert.match(html, /id="coverage"/);
    assert.match(html, /did not finish/);
  } finally {
    await close();
  }
});

test("a posting whose link the host refused to check is marked on the report, not shown as confirmed", async () => {
  const { client, close } = await connect();
  try {
    const jobs = [
      { ...ONE_JOB[0], link_status: "unconfirmed" },
      { title: "Dev", company: "Beta", apply_url: "https://example.com/jobs/2", link_status: "unchecked" },
      { title: "Ops", company: "Gamma", apply_url: "https://example.com/jobs/3", link_status: "confirmed" },
    ];
    const body = await callJson(client, "render_report", { jobs, title: "Links", open: false });
    const html = readFileSync(body.path, "utf8");
    assert.equal((html.match(/link unconfirmed/g) ?? []).length, 1);
    // A link no check ran on carries no badge: it was on the employer's open list when read.
    assert.doesNotMatch(html, /link not checked/);
    assert.match(html, /id="coverage"/, "the page also says how many links are unconfirmed");
    assert.match(html, /1 of the 3 postings/);
  } finally {
    await close();
  }
});

test("a tool call with more argument elements than the server accepts is refused before validation", async () => {
  const { client, close } = await connect();
  try {
    const urls = Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, (_, i) => `https://example.com/${i}`);
    const result = (await client.callTool({ name: "verify_jobs", arguments: { urls } })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", new RegExp(String(MAX_TOOL_INPUT_ELEMENTS)));
  } finally {
    await close();
  }
});

// Review finding 17: scan_site and expand_career_page ran on regardless when the client cancelled the call.
for (const [name, args] of [
  ["scan_site", { sites: ["cancel-me.example"] }],
  ["expand_career_page", { urls: ["https://cancel-me.example/careers"] }],
] as const) {
  test(`cancelling the ${name} call aborts the requests it has in flight`, async (t) => {
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    let sawAbort = false;
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        started();
        init?.signal?.addEventListener("abort", () => {
          sawAbort = true;
          reject(init.signal!.reason);
        });
      })) as typeof fetch;
    const { client, close } = await connect();
    try {
      const controller = new AbortController();
      const call = client.callTool({ name, arguments: args }, { signal: controller.signal });
      await inFlight;
      controller.abort();
      await call.catch(() => undefined);
      for (let i = 0; i < 50 && !sawAbort; i++) await new Promise((r) => setTimeout(r, 5));
      assert.ok(sawAbort, "the request in flight saw the client's cancellation");
    } finally {
      await close();
    }
  });
}

// Staff review finding 2, end to end: two requisitions with one label, paid and verified differently, must each keep their own pay and status on the page.
test("a report from a sweep keeps each same-label requisition's own pay and link status", async () => {
  const { client, close } = await connect();
  try {
    const twin = (n: number, salary: string | null) => ({
      id: `t${n}`,
      title: "Senior SDET",
      company: "Acme",
      location: "Austin, TX",
      remote: false,
      workplace: null,
      posted_at: new Date().toISOString(),
      freshness_confidence: "high",
      source: "greenhouse",
      apply_url: `https://job-boards.greenhouse.io/acme/jobs/${n}`,
      snippet: "",
      salary,
    });
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 72 } as never, async ({ onJob }) => {
      onJob(twin(1, "$100,000") as never);
      onJob(twin(2, "$200,000") as never);
      return { boards_read: 1, slice_total: 1 };
    });
    for (let i = 0; i < 50 && listSweeps().find((v) => v.id === handle.id)?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const body = await callJson(client, "render_report", {
      jobs: [
        { ...twin(1, null), link_status: "confirmed" },
        { ...twin(2, null), link_status: "unconfirmed" },
      ],
      title: "Twins",
      open: false,
      window: "all",
      sweep_id: handle.id,
    });
    const html = readFileSync(body.path, "utf8");
    const card = (n: number) => {
      const at = html.indexOf(`href="https://job-boards.greenhouse.io/acme/jobs/${n}"`);
      assert.ok(at >= 0, `requisition ${n} has its own row`);
      return html.slice(at, html.indexOf("</li>", at));
    };
    assert.match(card(1), /\$100,000/);
    assert.doesNotMatch(card(1), /link unconfirmed/);
    assert.match(card(2), /\$200,000/);
    assert.match(card(2), /link unconfirmed/);
  } finally {
    await close();
  }
});

test("cancel_sweep stops a running sweep and keeps what it found readable", async () => {
  const { client, close } = await connect();
  try {
    let stopped = false;
    const handle = startSweep({ roles: ["QA Engineer"], freshness_hours: 72 } as never, ({ onJob, signal }) => {
      onJob({
        ...ONE_JOB[0],
        id: "j1",
        location: "",
        remote: true,
        workplace: null,
        posted_at: null,
        freshness_confidence: "low",
        source: "web",
        snippet: "",
        salary: null,
      } as never);
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => ((stopped = true), reject(new Error("aborted")))),
      );
    });
    const result = await callJson(client, "cancel_sweep", { sweep_id: handle.id });
    assert.equal(result.outcome, "cancelled");
    assert.ok(stopped, "the sweep's own signal was aborted");
    const view = await callJson(client, "sweep_results", { sweep_id: handle.id });
    assert.equal(view.status, "cancelled");
    assert.equal(view.jobs.length, 1, "what it found stays readable");
    assert.equal((await callJson(client, "cancel_sweep", { sweep_id: handle.id })).outcome, "not_running");
    assert.equal((await callJson(client, "cancel_sweep", { sweep_id: "nope" })).outcome, "missing");
  } finally {
    await close();
  }
});

// Staff review finding 6, through to HTML: a sweep whose every catalogued board refused the read must say so on the page.
test("a report from a sweep whose boards all refused the read carries the coverage notice", async () => {
  const { client, close } = await connect();
  try {
    const input = { roles: ["QA Engineer"], sources: ["greenhouse"], exhaustive: true, freshness_hours: 72 };
    const handle = startSweep(
      input as never,
      createSweepRunner(input as never, {
        // No real board refresh in the background: it would outlive the test and touch shared state.
        boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
        catalog: ["one", "two"].map((token) => ({
          name: token,
          source: "greenhouse",
          token,
          industry: "",
          country: "",
        })),
        expand: async ({ boards }) => ({
          jobs: [],
          warnings: boards.map((b) => `${b.token} answered HTTP 403`),
          boards: boards.map((b) => ({ ...b, reachable: false })),
        }),
      }),
    );
    for (let i = 0; i < 100 && listSweeps().find((v) => v.id === handle.id)?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const body = await callJson(client, "render_report", {
      jobs: [
        {
          id: "s1",
          title: "QA Engineer",
          company: "Elsewhere",
          location: "Remote",
          remote: true,
          workplace: null,
          posted_at: new Date().toISOString(),
          freshness_confidence: "high",
          source: "lever",
          apply_url: "https://jobs.lever.co/elsewhere/1",
          snippet: "",
          salary: null,
        },
      ],
      title: "Refused",
      open: false,
      window: "all",
      sweep_id: handle.id,
    });
    const html = readFileSync(body.path, "utf8");
    assert.match(html, /Incomplete coverage: [^<]*failed \(2 of 2 catalogued boards could not be read\)/);
  } finally {
    await close();
  }
});
