import test from "node:test";
import assert from "node:assert/strict";

import { checkRateLimit, RateLimitError, resetRateLimits } from "../src/mcp/rateLimit.js";

test.afterEach(() => {
  resetRateLimits();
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
