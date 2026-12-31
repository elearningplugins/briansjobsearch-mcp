import test from "node:test";
import assert from "node:assert/strict";
import {
  hostCooloffState,
  httpFetch,
  noteHostThrottled,
  parseRetryAfter,
  resetHostCooloff,
  resetHostGates,
} from "../src/core/http.js";

// Issue #60: 15,256 HTTP 429s in one sweep, and nothing read what the server said about when to come back.

const NOW = Date.parse("2026-12-31T12:00:00Z");

function withEnv(t: test.TestContext, values: Record<string, string>): void {
  const original = globalThis.fetch;
  const previous = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  Object.assign(process.env, values);
  resetHostCooloff();
  resetHostGates();
  t.after(() => {
    globalThis.fetch = original;
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetHostCooloff();
    resetHostGates();
  });
}

test("Retry-After is read in both forms the standard allows, and ignored when malformed", () => {
  assert.equal(parseRetryAfter("120", NOW), 120_000);
  assert.equal(parseRetryAfter(" 0 ", NOW), 0);
  assert.equal(parseRetryAfter("Thu, 31 Dec 2026 12:00:30 GMT", NOW), 30_000);
  assert.equal(parseRetryAfter("Thu, 31 Dec 2026 11:59:00 GMT", NOW), 0, "a date already past means now");
  for (const bad of [null, "", "soon", "-5", "1.5", "12abc", "Thu, 99 Foo 2026"])
    assert.equal(parseRetryAfter(bad, NOW), null, `${String(bad)} is not a Retry-After`);
});

test("a very long Retry-After is capped, so one header cannot silence a host for a day", () => {
  assert.equal(parseRetryAfter("86400", NOW), 600_000);
});

test("a 429's Retry-After sets the host's cool-off when it is longer than the local backoff", (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "50" });
  noteHostThrottled("https://told.example/a", NOW, 30_000);
  assert.equal(hostCooloffState("told.example")?.until, NOW + 30_000);
});

test("the local backoff stands when it is longer than the server asked", (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "5000" });
  noteHostThrottled("https://brief.example/a", NOW, 1_000);
  assert.equal(hostCooloffState("brief.example")?.until, NOW + 5_000);
});

test("a later refusal never shortens a deadline already set", (t) => {
  // Two requests in flight: the first answer says 30 seconds, the second arrives a moment later with no header.
  withEnv(t, { BJS_HOST_COOLOFF_MS: "50" });
  noteHostThrottled("https://pair.example/a", NOW, 30_000);
  noteHostThrottled("https://pair.example/b", NOW + 10);
  assert.equal(hostCooloffState("pair.example")?.until, NOW + 30_000);
});

test("two hosts keep their own retry times", (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "50" });
  noteHostThrottled("https://one.example/a", NOW, 2_000);
  noteHostThrottled("https://two.example/a", NOW, 40_000);
  assert.equal(hostCooloffState("one.example")?.until, NOW + 2_000);
  assert.equal(hostCooloffState("two.example")?.until, NOW + 40_000);
});

test("a fetched 429 with Retry-After defers the next request to that host instead of retrying early", async (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "20", BJS_HOST_MAX_WAIT_MS: "500" });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
  }) as typeof fetch;
  const started = Date.now();
  await assert.rejects(() => httpFetch("https://heeded.example/a", { retries: 2 }), { name: "RateLimitedError" });
  assert.equal(calls, 1, "the retries are not spent asking again inside the server's thirty seconds");
  assert.ok(Date.now() - started < 400, "and the caller is told at once rather than parked");
  const state = hostCooloffState("heeded.example");
  assert.ok(state && state.until - Date.now() > 25_000, "the host waits out what it asked for");
});

test("a short Retry-After within the caller's patience is waited out and then retried", async (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "10", BJS_HOST_MAX_WAIT_MS: "5000" });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": "1" } })
      : new Response("ok", { status: 200 });
  }) as typeof fetch;
  const started = Date.now();
  const response = await httpFetch("https://patient.example/a", { retries: 1 });
  assert.equal(response.status, 200);
  assert.ok(Date.now() - started >= 900, `it waited the second the server asked for (${Date.now() - started}ms)`);
});

test("a malformed Retry-After falls back to the local backoff", async (t) => {
  withEnv(t, { BJS_HOST_COOLOFF_MS: "40", BJS_HOST_MAX_WAIT_MS: "5000" });
  globalThis.fetch = (async () =>
    new Response("slow down", { status: 429, headers: { "retry-after": "whenever" } })) as typeof fetch;
  const before = Date.now();
  await httpFetch("https://vague.example/a", { retries: 0 }).catch(() => {});
  const state = hostCooloffState("vague.example");
  assert.ok(state, "the refusal is still noted");
  assert.ok(state!.until - before <= 1_000, "with the local backoff, not some long default");
});
