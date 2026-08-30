import test from "node:test";
import assert from "node:assert/strict";

import { checkRateLimit, RateLimitError, resetRateLimits, setNowForTests } from "../src/mcp/rateLimit.js";

test.afterEach(() => {
  resetRateLimits();
  setNowForTests(null);
});

test("allows bursts then rejects repeated expensive calls", () => {
  checkRateLimit("deep_sweep");
  assert.throws(() => {
    checkRateLimit("deep_sweep");
    checkRateLimit("deep_sweep");
  }, RateLimitError);
});

test("tools without limits are always allowed", () => {
  assert.doesNotThrow(() => {
    for (let i = 0; i < 20; i++) checkRateLimit("plan_search");
  });
});

test("RateLimitError names the tool in message and error name", () => {
  checkRateLimit("deep_sweep");
  try {
    checkRateLimit("deep_sweep");
    assert.fail("expected rate limit");
  } catch (error) {
    assert.ok(error instanceof RateLimitError);
    assert.equal(error.name, "RateLimitError");
    assert.match(error.message, /deep_sweep/);
    assert.match(error.message, /Wait a moment/);
  }
});

test("verify_jobs allows five quick calls then rate limits", () => {
  for (let i = 0; i < 5; i++) checkRateLimit("verify_jobs");
  assert.throws(() => checkRateLimit("verify_jobs"), RateLimitError);
});

test("expand_boards allows two immediate calls", () => {
  checkRateLimit("expand_boards");
  checkRateLimit("expand_boards");
  assert.throws(() => checkRateLimit("expand_boards"), RateLimitError);
});

test("cost can consume more than one token", () => {
  for (let i = 0; i < 5; i++) checkRateLimit("verify_jobs", 1);
  assert.throws(() => checkRateLimit("verify_jobs", 1), RateLimitError);
  resetRateLimits();
  checkRateLimit("verify_jobs", 3);
  checkRateLimit("verify_jobs", 2);
  assert.throws(() => checkRateLimit("verify_jobs", 1), RateLimitError);
});

test("tokens refill after elapsed time", () => {
  let clock = 1_000_000;
  setNowForTests(() => clock);
  checkRateLimit("deep_sweep");
  assert.throws(() => checkRateLimit("deep_sweep"), RateLimitError);
  clock += 300_000;
  assert.doesNotThrow(() => checkRateLimit("deep_sweep"));
});

test("each configured tool accepts at least one call", () => {
  for (const tool of [
    "find_jobs",
    "expand_boards",
    "verify_jobs",
    "deep_sweep",
    "vendor_search",
    "scan_site",
    "expand_career_page",
    "discover_wellfound",
    "discover_hacker_news",
    "discover_bluesky",
  ]) {
    resetRateLimits();
    assert.doesNotThrow(() => checkRateLimit(tool), tool);
  }
});
