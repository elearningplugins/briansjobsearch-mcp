import test from "node:test";
import assert from "node:assert/strict";

import { notifyProgress, withMcpSignal, type McpExtra } from "../src/mcp/mcpContext.js";

function extra(overrides: Partial<McpExtra> & { progressToken?: string | number } = {}): McpExtra {
  const sent: unknown[] = [];
  const { progressToken, ...rest } = overrides;
  return {
    ...rest,
    mcpReq: {
      signal: AbortSignal.timeout(60_000),
      _meta: progressToken === undefined ? {} : { progressToken },
      notify: async (n: unknown) => {
        sent.push(n);
      },
      ...rest.mcpReq,
    },
    sent,
  } as unknown as McpExtra & { sent: unknown[] };
}

test("notifyProgress is a no-op without a progress token", async () => {
  const e = extra();
  await notifyProgress(e, { progress: 0.5, message: "hi" });
  assert.equal((e as McpExtra & { sent: unknown[] }).sent.length, 0);
});

test("notifyProgress sends notifications/progress when token is set", async () => {
  const e = extra({ progressToken: "tok-1" });
  await notifyProgress(e, { progress: 2, total: 5, message: "working" });
  assert.deepEqual((e as McpExtra & { sent: unknown[] }).sent, [
    {
      method: "notifications/progress",
      params: { progressToken: "tok-1", progress: 2, total: 5, message: "working" },
    },
  ]);
});

test("withMcpSignal runs work under the client abort signal", async () => {
  const ac = new AbortController();
  let seen = false;
  await withMcpSignal({ mcpReq: { signal: ac.signal } } as unknown as McpExtra, async () => {
    seen = ac.signal.aborted === false;
  });
  assert.equal(seen, true);
});
