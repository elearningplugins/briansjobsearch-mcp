import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { httpFetch, httpText, isAbortError, mapLimit } from "../src/core/http.js";
import { currentDeadline, withDeadline } from "../src/core/deadline.js";

/**
 * A caller's deadline has to reach the request itself, not only the decision to
 * start one (#12). A budget that decides whether to *begin* a request still
 * pays 15s of timeout plus two backoff waits and two more attempts for one that
 * has already begun, which is exactly the case a deadline exists for.
 */

const realFetch = globalThis.fetch;
function restore() {
  globalThis.fetch = realFetch;
}

/** A response that never arrives until its own signal is aborted. */
function hangingFetch(onCall: () => void) {
  return (async (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      onCall();
      init.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
    })) as unknown as typeof fetch;
}

function okFetch(onCall: () => void, body = "{}") {
  return (async () => {
    onCall();
    return { ok: true, status: 200, text: async () => body } as Response;
  }) as unknown as typeof fetch;
}

test("an already-aborted signal costs no request at all", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = okFetch(() => calls++);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => httpFetch("https://example.test/a", { signal: controller.signal }), isAbortError);
  assert.equal(calls, 0);
});

test("aborting mid-request ends it rather than waiting out the timeout", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = hangingFetch(() => calls++);
  const controller = new AbortController();
  const started = Date.now();
  const pending = httpFetch("https://example.test/a", { signal: controller.signal, timeoutMs: 20_000 });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(() => pending, isAbortError);
  assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started}ms of a 20s timeout`);
  assert.equal(calls, 1, "and it is not retried: a deadline is not a flaky network");
});

test("a deadline is not retried, where an ordinary failure is", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new TypeError("terminated");
  }) as unknown as typeof fetch;
  await assert.rejects(() => httpFetch("https://example.test/a", { retries: 2 }));
  assert.equal(calls, 3, "an ordinary failure still gets its retries");
});

test("aborting during the backoff wait cuts it short instead of sleeping it out", async (t) => {
  t.after(restore);
  // The wait between attempts is the other place a deadline used to be ignored:
  // the request had already failed, and we sat out 500ms, then 1000ms, before
  // asking whether anyone still wanted the answer.
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new TypeError("terminated");
  }) as unknown as typeof fetch;
  const controller = new AbortController();
  const started = Date.now();
  const pending = httpFetch("https://example.test/a", { signal: controller.signal, retries: 3 });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(() => pending, isAbortError);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 400, `waited ${elapsed}ms of a 500ms backoff`);
  assert.equal(calls, 1);
});

test("httpText carries the deadline into the body read and its own retry loop", async (t) => {
  t.after(restore);
  // A body that trickles: the response has arrived, the read has not finished,
  // and httpFetch has already stopped watching the clock for it.
  let calls = 0;
  let cancelled = false;
  globalThis.fetch = (async () => {
    calls++;
    let failRead: (error: unknown) => void = () => {};
    return {
      ok: true,
      status: 200,
      body: {
        cancel: async () => {
          cancelled = true;
          failRead(new TypeError("terminated"));
        },
      },
      text: () => new Promise<string>((_resolve, reject) => { failRead = reject; }),
    } as unknown as Response;
  }) as unknown as typeof fetch;
  const controller = new AbortController();
  const pending = httpText("https://example.test/big", { signal: controller.signal, retries: 2 });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(() => pending, isAbortError);
  assert.equal(calls, 1, "the body read is aborted, and the read is not retried past the deadline");
  assert.equal(cancelled, true, "and the stream is cancelled rather than left holding the socket");
});

test("a request that finishes leaves no listener on a caller's signal", async (t) => {
  t.after(restore);
  // The signal outlives the request — one deadline covers a whole run of them —
  // so a listener left behind per request is a leak that grows with the run.
  globalThis.fetch = okFetch(() => {});
  const controller = new AbortController();
  for (let i = 0; i < 5; i++) await httpText(`https://example.test/${i}`, { signal: controller.signal });
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("no signal means exactly the behaviour there was before", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = okFetch(() => calls++, '{"ok":true}');
  const result = await httpText("https://example.test/a");
  assert.deepEqual(result, { ok: true, status: 200, text: '{"ok":true}' });
  assert.equal(calls, 1);
});

test("isAbortError knows a deadline from a network failure", () => {
  assert.equal(isAbortError(new DOMException("aborted", "AbortError")), true);
  assert.equal(isAbortError(new TypeError("terminated")), false);
  assert.equal(isAbortError(null), false);
  assert.equal(isAbortError("AbortError"), false);
});

// ---------------------------------------------------------------------------
// The ambient deadline (#12)
// ---------------------------------------------------------------------------

test("a request inside a deadline scope inherits it without being told", async (t) => {
  t.after(restore);
  // What lets a sweep be bounded without thirty per-platform readers each
  // learning about budgets. See deadline.ts.
  let calls = 0;
  globalThis.fetch = hangingFetch(() => calls++);
  const started = Date.now();
  await assert.rejects(
    () => withDeadline(60, () => httpFetch("https://example.test/a", { timeoutMs: 20_000 })),
    isAbortError,
  );
  assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started}ms of a 20s timeout`);
  assert.equal(calls, 1);
});

test("the deadline follows an await chain and concurrent work alike", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = hangingFetch(() => calls++);
  const deep = async () => {
    await Promise.resolve();
    return mapLimit([1, 2, 3], 3, () => httpFetch("https://example.test/a", { timeoutMs: 20_000 }));
  };
  const started = Date.now();
  await assert.rejects(() => withDeadline(60, deep), isAbortError);
  assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started}ms`);
  assert.equal(calls, 3, "every branch of the concurrency was under the same clock");
});

test("an explicit signal wins over the ambient one, which is a floor not an override", async (t) => {
  t.after(restore);
  globalThis.fetch = okFetch(() => {});
  const mine = new AbortController();
  // The ambient deadline would abort at 20ms; the explicit signal never does.
  const result = await withDeadline(20, async () => {
    await new Promise((r) => setTimeout(r, 60));
    return httpText("https://example.test/a", { signal: mine.signal });
  });
  assert.equal(result.ok, true);
});

test("no deadline in scope leaves requests exactly as they were", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = okFetch(() => calls++);
  const result = await withDeadline(undefined, () => httpText("https://example.test/a"));
  assert.equal(result.ok, true);
  assert.equal(calls, 1);
  assert.equal(currentDeadline(), undefined, "and the scope leaves nothing behind");
});

test("the scope does not leak to work started outside it", async (t) => {
  t.after(restore);
  globalThis.fetch = okFetch(() => {});
  await withDeadline(10, async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  // The deadline has expired; a request made after the scope must not see it.
  const after = await httpText("https://example.test/a");
  assert.equal(after.ok, true);
  assert.equal(currentDeadline(), undefined);
});
