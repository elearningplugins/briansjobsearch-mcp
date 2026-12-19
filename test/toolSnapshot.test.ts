import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../src/mcp/server.js";
import { resetSweeps } from "../src/core/sweepJobs.js";

/** The committed contract, read from the source tree rather than dist so an update lands where review sees it. */
const SNAPSHOT = fileURLToPath(new URL("../../test/fixtures/tool-contract.json", import.meta.url));

/** Drops prose, which changes with catalog counts and wording, and keeps every name, type, bound, requirement and annotation. */
function contractOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(contractOf);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "description")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, contractOf(item)]),
  );
}

/** Lists the tools a client sees with advanced tools off and on. */
async function listings(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const previous = process.env.BJS_ADVANCED_TOOLS;
  try {
    for (const [mode, flag] of [
      ["default", undefined],
      ["advanced", "1"],
    ] as const) {
      if (flag === undefined) delete process.env.BJS_ADVANCED_TOOLS;
      else process.env.BJS_ADVANCED_TOOLS = flag;
      const server = createServer();
      const client = new Client({ name: "snapshot", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(b), client.connect(a)]);
      // Listing first arms the client\'s output validation, as a real host does.
      await client.listTools();
      const { tools } = await client.listTools();
      out[mode] = contractOf(tools);
      resetSweeps();
      await Promise.all([client.close(), server.close()]);
    }
  } finally {
    if (previous === undefined) delete process.env.BJS_ADVANCED_TOOLS;
    else process.env.BJS_ADVANCED_TOOLS = previous;
  }
  return out;
}

test("the advertised tool contract matches test/fixtures/tool-contract.json", async () => {
  const current = JSON.parse(JSON.stringify(await listings())) as unknown;
  if (process.env.BJS_UPDATE_TOOL_CONTRACT === "1") writeFileSync(SNAPSHOT, `${JSON.stringify(current, null, 2)}\n`);
  const committed = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as unknown;
  assert.deepEqual(
    current,
    committed,
    "A tool's names, schemas or annotations changed. If that is intended, run BJS_UPDATE_TOOL_CONTRACT=1 npm test and commit the fixture.",
  );
});
