import test from "node:test";
import assert from "node:assert/strict";

import { ChromeProvider } from "../src/providers/chrome.js";
import type { DiscoveryQuery } from "../src/core/queries.js";

const QUERY: DiscoveryQuery = {
  query: '"Product Manager" site:greenhouse.io',
  source: "greenhouse",
  role: "Product Manager",
  freshnessHours: 24,
};

/**
 * Drives the provider against a scripted page: the extractor returns each
 * scripted result in turn, standing in for a challenge the user then solves.
 */
function providerWithScriptedPage(script: unknown[], challengeWaitMs: number) {
  const calls = { evaluations: 0, broughtToFront: 0, closed: 0 };

  const page = {
    targetId: "t",
    sessionId: "s",
    evaluate: async () => script[Math.min(calls.evaluations++, script.length - 1)],
    currentUrl: async () => "https://www.google.com/search",
    bringToFront: async () => {
      calls.broughtToFront++;
    },
    close: async () => {
      calls.closed++;
    },
  };

  const provider = new ChromeProvider(
    "http://127.0.0.1:9",
    "google",
    0,
    challengeWaitMs,
    (async () => page) as never,
  );
  // The browser connection is the only other thing stubbed; the decision logic is real.
  (provider as unknown as { connect: () => Promise<unknown> }).connect = async () => ({});
  return { provider, calls };
}

async function runWith(script: unknown[], challengeWaitMs: number) {
  const { provider, calls } = providerWithScriptedPage(script, challengeWaitMs);
  const hits = await provider.search(QUERY).catch((error: Error) => error);
  return { hits, calls, notices: provider.drainNotices() };
}

test("a clean SERP returns hits without bothering the user", async () => {
  const { hits, calls, notices } = await runWith(
    [{ status: "ok", results: [{ url: "https://job-boards.greenhouse.io/a/jobs/1", title: "PM", snippet: "s" }] }],
    5_000,
  );
  assert.ok(Array.isArray(hits));
  assert.equal((hits as unknown[]).length, 1);
  assert.equal(calls.broughtToFront, 0);
  assert.deepEqual(notices, []);
});

test("a CAPTCHA is raised to the user and the search resumes once solved", async () => {
  const { hits, calls, notices } = await runWith(
    [
      { status: "blocked", message: "challenge" },
      { status: "blocked", message: "challenge" },
      { status: "ok", results: [{ url: "https://job-boards.greenhouse.io/a/jobs/1", title: "PM", snippet: "s" }] },
    ],
    30_000,
  );
  assert.ok(Array.isArray(hits), "solving the challenge should yield hits");
  assert.equal((hits as unknown[]).length, 1);
  assert.equal(calls.broughtToFront, 1, "the window must be raised so it can be solved");
  // The notice has to say *where*: a buried window is not "on your screen".
  assert.match(notices.join(" "), /solve it in the chrome instance/i);
  assert.match(notices.join(" "), /127\.0\.0\.1:9/, "it must name the browser to look in");
  assert.match(notices.join(" "), /resumed/i);
});

test("an unanswered challenge eventually gives up and says so", async () => {
  const { hits, notices } = await runWith([{ status: "blocked", message: "challenge" }], 4_000);
  assert.ok(hits instanceof Error, "an unsolved challenge is still a failure");
  assert.match(notices.join(" "), /not solved in time/i);
});

test("waiting can be switched off entirely for unattended runs", async () => {
  const { hits, calls, notices } = await runWith([{ status: "blocked", message: "challenge" }], 0);
  assert.ok(hits instanceof Error);
  assert.equal(calls.broughtToFront, 0, "nobody is watching, so do not raise a window");
  assert.deepEqual(notices, []);
});

test("the tab is always closed, challenge or not", async () => {
  const { calls } = await runWith([{ status: "blocked", message: "challenge" }], 0);
  assert.equal(calls.closed, 1);
});
