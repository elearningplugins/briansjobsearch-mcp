import test from "node:test";
import assert from "node:assert/strict";

import { Pacer, pacerFor } from "../src/core/pacer.js";

test("a zero interval does not wait at all", async () => {
  const pacer = new Pacer({ intervalMs: 0 });
  const started = Date.now();
  await pacer.wait();
  await pacer.wait();
  assert.ok(Date.now() - started < 50);
});

test("consecutive queries are spaced out", async () => {
  const pacer = new Pacer({ intervalMs: 120, jitter: 0 });
  const started = Date.now();
  await pacer.wait();
  await pacer.wait();
  await pacer.wait();
  // First is immediate; the next two each wait an interval.
  assert.ok(Date.now() - started >= 200, "queries should be spaced, not burst");
});

test("jitter keeps the rhythm from being metronomic", async () => {
  const gaps = new Set<number>();
  for (let run = 0; run < 6; run++) {
    const pacer = new Pacer({ intervalMs: 60, jitter: 0.5 });
    await pacer.wait();
    const started = Date.now();
    await pacer.wait();
    gaps.add(Date.now() - started);
  }
  assert.ok(gaps.size > 1, "gaps should vary between runs");
});

test("a challenge backs the interval off and stands down", async () => {
  const pacer = new Pacer({ intervalMs: 100, cooloffMs: 30, backoffFactor: 3 });
  assert.equal(await pacer.challenged(), true);
  assert.equal(pacer.currentIntervalMs, 300);
  assert.equal(pacer.challengeCount, 1);
});

test("the interval cannot back off past its ceiling", async () => {
  const pacer = new Pacer({ intervalMs: 100, cooloffMs: 1, backoffFactor: 10, maxIntervalMs: 500, maxChallenges: 99 });
  await pacer.challenged();
  await pacer.challenged();
  assert.equal(pacer.currentIntervalMs, 500);
});

test("enough challenges abandons the sweep instead of digging in", async () => {
  const pacer = new Pacer({ intervalMs: 10, cooloffMs: 1, maxChallenges: 2 });
  assert.equal(await pacer.challenged(), true);
  assert.equal(pacer.exhausted, false);
  assert.equal(await pacer.challenged(), false);
  assert.equal(pacer.exhausted, true);
});

test("a cooloff delays the next query, not just the one that was challenged", async () => {
  const pacer = new Pacer({ intervalMs: 0, cooloffMs: 150, maxChallenges: 9 });
  await pacer.challenged();
  const started = Date.now();
  await pacer.wait();
  assert.ok(Date.now() - started >= 100, "the whole sweep should stand down");
});

test("the environment overrides the provider's own pacing hint", () => {
  assert.equal(pacerFor(2_000, { BJS_SEARCH_INTERVAL_MS: "45000" }).currentIntervalMs, 45_000);
  assert.equal(pacerFor(2_000, {}).currentIntervalMs, 2_000);
  // An explicit zero is a real choice, not a missing value.
  assert.equal(pacerFor(2_000, { BJS_SEARCH_INTERVAL_MS: "0" }).currentIntervalMs, 0);
  assert.equal(pacerFor(2_000, { BJS_SEARCH_INTERVAL_MS: "nonsense" }).currentIntervalMs, 2_000);
});
