import test from "node:test";
import assert from "node:assert/strict";

import { guarded } from "../src/mcp/guard.js";
import { checkRateLimit, resetRateLimits } from "../src/mcp/rateLimit.js";
import type { McpExtra } from "../src/mcp/mcpContext.js";

test.afterEach(() => {
  resetRateLimits();
});

function extra(progressToken?: string | number): McpExtra & { sent: unknown[] } {
  const sent: unknown[] = [];
  return {
    mcpReq: {
      signal: AbortSignal.timeout(60_000),
      _meta: progressToken === undefined ? {} : { progressToken },
      notify: async (n: unknown) => {
        sent.push(n);
      },
    },
    sent,
  } as unknown as McpExtra & { sent: unknown[] };
}

test("guarded returns textResult JSON for successful handlers", async () => {
  const out = (await guarded("plan_search", undefined, () => ({ ok: true }))) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(out.isError, undefined);
  const parsed: unknown = JSON.parse(out.content[0]!.text);
  assert.deepEqual(parsed, { ok: true });
});

test("guarded maps rate limits to isError without throwing", async () => {
  checkRateLimit("deep_sweep");
  const out = (await guarded("deep_sweep", undefined, () => ({ ok: true }))) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(out.isError, true);
  assert.match(out.content[0]!.text, /Rate limit exceeded for deep_sweep/);
});

test("guarded sends start and done progress when requested", async () => {
  const e = extra("p1");
  await guarded("plan_search", e, () => ({ n: 1 }), {
    progress: { start: "Starting…", done: "Done." },
  });
  assert.equal(e.sent.length, 2);
  assert.deepEqual(e.sent[0], {
    method: "notifications/progress",
    params: { progressToken: "p1", progress: 0, message: "Starting…" },
  });
  assert.deepEqual(e.sent[1], {
    method: "notifications/progress",
    params: { progressToken: "p1", progress: 1, total: 1, message: "Done." },
  });
});

test("guarded wraps handler failures as isError tool results", async () => {
  const out = (await guarded("plan_search", undefined, () => {
    throw new Error("boom");
  })) as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(out.isError, true);
  assert.match(out.content[0]!.text, /plan_search failed: Error: boom/);
});

test("guarded can run under the MCP abort signal", async () => {
  const ac = new AbortController();
  const out = (await guarded(
    "plan_search",
    { mcpReq: { signal: ac.signal } } as unknown as McpExtra,
    () => ({ fine: true }),
    {
      signal: true,
    },
  )) as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(out.isError, undefined);
  assert.deepEqual(JSON.parse(out.content[0]!.text), { fine: true });
});
