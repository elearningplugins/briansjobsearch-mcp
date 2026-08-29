import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { httpFetch, httpText, isAbortError, mapLimit,
  resetHostCooloff,
  hostCooloffState,
} from "../src/core/http.js";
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

/**
 * A body read that only ever settles because the deadline cancelled it.
 *
 * These fixtures stand in for a stream the caller is still reading when the
 * deadline fires, so the read promise is deliberately never resolved. The
 * rejection then arrives from `body.cancel()`, which `underDeadline` fires and
 * forgets — the race has already rejected through the abort path, so nothing is
 * awaiting it.
 *
 * That leaves a promise whose rejection lands with no handler, and possibly
 * after the test has returned. Node 20's runner treats that as the test still
 * being in flight and cancels it and every test after it in the file — which is
 * how the suite came to exit 1 on the version CI runs while passing on 24. The
 * catch here settles it locally without changing what the code under test sees.
 */
/**
 * Keeps the event loop alive while a test waits on a deadline.
 *
 * `withDeadline` unrefs its timer on purpose: a budget must never be the reason
 * a process stays up. In these tests that timer is the *only* pending work — the
 * body read never resolves by design — so the loop drains before the deadline
 * fires. Node 20's test runner treats that as the test still being in flight and
 * cancels it and every test after it in the file, which is how this suite came
 * to exit 1 on the version CI runs while passing on 24.
 *
 * A ref'd timer for the duration is the smallest honest fix: it changes nothing
 * about the code under test, only about whether Node keeps looking.
 */
async function whileLoopAlive<T>(work: () => Promise<T>): Promise<T> {
  const keepAlive = setTimeout(() => {}, 5_000);
  try {
    return await work();
  } finally {
    clearTimeout(keepAlive);
  }
}

function hangingRead<T>(register: (fail: (error: unknown) => void) => void): Promise<T> {
  const promise = new Promise<T>((_resolve, reject) => register(reject));
  promise.catch(() => {});
  return promise;
}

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
      text: () => hangingRead<string>((fail) => { failRead = fail; }),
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

test("a body read by an httpFetch caller is under the deadline too", async (t) => {
  t.after(restore);
  // Most per-platform readers call httpFetch and then .json() themselves. The
  // request's own abort forwarding is gone by then, so without this the whole
  // catalog sweep is bounded everywhere except where the time actually goes.
  let cancelled = false;
  globalThis.fetch = (async () => {
    let failRead: (error: unknown) => void = () => {};
    return {
      ok: true,
      status: 200,
      body: { cancel: async () => { cancelled = true; failRead(new TypeError("terminated")); } },
      json: () => hangingRead((fail) => { failRead = fail; }),
      text: () => hangingRead<string>((fail) => { failRead = fail; }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const started = Date.now();
  await whileLoopAlive(() => assert.rejects(
    () => withDeadline(60, async () => {
      const response = await httpFetch("https://example.test/board", { timeoutMs: 20_000 });
      return response.json();
    }),
    isAbortError,
  ));
  assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started}ms`);
  assert.equal(cancelled, true);
});

test("guarding the body leaves no listener behind once a read completes", async (t) => {
  t.after(restore);
  // The reason this is a wrapper around the read rather than forwarding that
  // outlives httpFetch: one deadline covers a whole sweep of requests.
  globalThis.fetch = okFetch(() => {}, '{"jobs":[]}');
  const controller = new AbortController();
  for (let i = 0; i < 5; i++) {
    const response = await httpFetch(`https://example.test/${i}`, { signal: controller.signal });
    await response.text();
  }
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("an unguarded response still reads normally", async (t) => {
  t.after(restore);
  globalThis.fetch = okFetch(() => {}, '{"jobs":[1]}');
  const response = await httpFetch("https://example.test/a");
  assert.equal(await response.text(), '{"jobs":[1]}');
});

test("a cancelled stream still reports the deadline, not a broken endpoint", async (t) => {
  t.after(restore);
  // Cancelling makes the read in flight fail with a network error. If that
  // lands first, callers see "terminated" and remember a working board as
  // unreachable for the whole session.
  globalThis.fetch = (async () => {
    let failRead: (error: unknown) => void = () => {};
    return {
      ok: true,
      status: 200,
      body: { cancel: async () => failRead(new TypeError("terminated")) },
      text: () => hangingRead<string>((fail) => { failRead = fail; }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const controller = new AbortController();
  const response = await httpFetch("https://example.test/a", { signal: controller.signal });
  const pending = response.text();
  controller.abort();
  await assert.rejects(() => pending, isAbortError);
});

test("a read that fails on its own account past the deadline is still a deadline", async (t) => {
  t.after(restore);
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    text: () => new Promise<string>((_resolve, reject) => setTimeout(() => reject(new TypeError("terminated")), 30)),
  } as unknown as Response)) as unknown as typeof fetch;

  const controller = new AbortController();
  const response = await httpFetch("https://example.test/a", { signal: controller.signal });
  const pending = response.text().catch((error: unknown) => error);
  controller.abort();
  assert.equal(isAbortError(await pending), true);
});

/**
 * FINDING 19, second half. Reporting a 429 honestly was the first half; not
 * causing it is this one. `pacer.ts` does this for search engines and nothing
 * did it for ATS board reads, which went out through mapLimit with no per-host
 * interval at all — which is how a Workable sweep came back 12.5% reachable.
 */
test("a host that says 429 is given time before the next request to it", async () => {
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  process.env.BJS_HOST_COOLOFF_MS = "120";
  resetHostCooloff();
  globalThis.fetch = (async () => new Response("slow down", { status: 429 })) as typeof fetch;
  try {
    await httpFetch("https://throttled.example/api", { retries: 0 }).catch(() => {});
    const state = hostCooloffState("throttled.example");
    assert.ok(state, "the host is remembered as throttled");
    assert.ok(state!.until > Date.now(), "and is not to be called again yet");

    const started = Date.now();
    await httpFetch("https://throttled.example/api", { retries: 0 }).catch(() => {});
    // Half the interval: enough to prove it waited, loose enough that a busy
    // machine timing out at 119ms instead of 120 does not fail the suite.
    assert.ok(Date.now() - started >= 60, `the next request to that host waited (${Date.now() - started}ms)`);
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS; else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});

test("being throttled by one host does not slow down another", async () => {
  // A throttle is per host. Standing down globally would punish Greenhouse for
  // Workable's limits, and a sweep touches many platforms at once.
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  process.env.BJS_HOST_COOLOFF_MS = "5000";
  resetHostCooloff();
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes("busy.example")
      ? new Response("slow down", { status: 429 })
      : new Response("ok", { status: 200 })) as typeof fetch;
  try {
    await httpFetch("https://busy.example/a", { retries: 0 }).catch(() => {});
    const started = Date.now();
    const r = await httpFetch("https://calm.example/a", { retries: 0 });
    assert.equal(r.status, 200);
    assert.ok(Date.now() - started < 500, "the unrelated host was not made to wait");
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS; else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});

test("a successful response clears the host's cool-off", async () => {
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  // Small: the second call waits this out before succeeding, and the assertion
  // is about the state afterwards rather than about the wait.
  process.env.BJS_HOST_COOLOFF_MS = "80";
  resetHostCooloff();
  let first = true;
  globalThis.fetch = (async () => {
    if (first) { first = false; return new Response("slow", { status: 429 }); }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await httpFetch("https://recovers.example/a", { retries: 0 }).catch(() => {});
    assert.ok(hostCooloffState("recovers.example"), "throttled once");
    await httpFetch("https://recovers.example/a", { retries: 0 });
    assert.equal(hostCooloffState("recovers.example"), undefined,
      "a host that answered is no longer being stood back from");
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS; else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});
