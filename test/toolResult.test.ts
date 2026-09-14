import test from "node:test";
import assert from "node:assert/strict";
import { rec, text } from "../src/core/json.js";

import { errorResult, MAX_TOOL_RESULT_BYTES, structuredResult, textResult } from "../src/mcp/toolResult.js";

test("textResult serialises payloads as JSON text content", () => {
  const out = textResult({ ok: true, n: 1 });
  assert.deepEqual(out.content, [{ type: "text", text: JSON.stringify({ ok: true, n: 1 }, null, 2) }]);
  assert.equal((out as { isError?: boolean }).isError, undefined);
});

test("textResult truncates oversized payloads with a structured error note", () => {
  const big = "x".repeat(2_000_100);
  const out = textResult({ big });
  const parsed = rec(JSON.parse(out.content[0]!.text));
  assert.equal(parsed.error, "tool result truncated");
  assert.equal(parsed.max_bytes, MAX_TOOL_RESULT_BYTES);
  assert.match(text(parsed.hint), /Narrow filters/);
});

test("structuredResult marks oversized payloads as isError instead of omitting structuredContent", () => {
  const out = structuredResult({ big: "x".repeat(2_000_100) });
  assert.equal("isError" in out && out.isError, true);
  assert.equal("structuredContent" in out, false);
  assert.match(out.content[0]!.text, /size limit/i);
});

test("structuredResult includes structuredContent matching the JSON text", () => {
  const out = structuredResult({ ok: true });
  assert.equal(out.content[0]?.type, "text");
  assert.ok("structuredContent" in out);
  assert.deepEqual(out.structuredContent, { ok: true });
  assert.equal(out.content[0]?.text, JSON.stringify({ ok: true }, null, 2));
});

test("errorResult marks isError and returns the message as text", () => {
  const out = errorResult("something broke");
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: "text", text: "something broke" }]);
});
