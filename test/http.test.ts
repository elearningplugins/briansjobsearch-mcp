import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import fc from "fast-check";

import {
  httpFetch,
  httpText,
  httpTextPrefix,
  isAbortError,
  mapLimit,
  TransientError,
  RateLimitedError,
  recycleConnectionPools,
  resetPoolRecycling,
  resetHostCooloff,
  hostCooloffState,
  resetHostGates,
  hostGateState,
  hostLimitState,
  noteHostThrottled,
  noteHostOk,
} from "../src/core/http.js";
import { currentDeadline, withDeadline } from "../src/core/deadline.js";
import { publicOnlyDispatcher } from "../src/core/safeUrl.js";
import { urlOf } from "./helpers/urlOf.js";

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
      text: () =>
        hangingRead<string>((fail) => {
          failRead = fail;
        }),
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

test("an explicit signal combines with the ambient one, so a request cannot outlive the deadline around it", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = okFetch(() => calls++);
  const mine = new AbortController();
  // The ambient deadline aborts at 20ms; the explicit signal never does, and must not let the request escape it.
  await assert.rejects(
    withDeadline(20, async () => {
      await new Promise((r) => setTimeout(r, 60));
      return httpText("https://example.test/a", { signal: mine.signal });
    }),
  );
  assert.equal(calls, 0);
  // Outside any deadline the explicit signal alone governs.
  const free = await httpText("https://example.test/a", { signal: mine.signal });
  assert.equal(free.ok, true);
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
      body: {
        cancel: async () => {
          cancelled = true;
          failRead(new TypeError("terminated"));
        },
      },
      json: () =>
        hangingRead((fail) => {
          failRead = fail;
        }),
      text: () =>
        hangingRead<string>((fail) => {
          failRead = fail;
        }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const started = Date.now();
  await whileLoopAlive(() =>
    assert.rejects(
      () =>
        withDeadline(60, async () => {
          const response = await httpFetch("https://example.test/board", { timeoutMs: 20_000 });
          return response.json() as Promise<unknown>;
        }),
      isAbortError,
    ),
  );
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
      text: () =>
        hangingRead<string>((fail) => {
          failRead = fail;
        }),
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
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      text: () => new Promise<string>((_resolve, reject) => setTimeout(() => reject(new TypeError("terminated")), 30)),
    }) as unknown as Response) as unknown as typeof fetch;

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
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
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
    urlOf(input).includes("busy.example")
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
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});

test("a 429 from one Recruitee board slows the next board on the platform, not just that subdomain", async () => {
  // Every Recruitee and Personio board is its own subdomain, so a per-hostname cool-off never applied twice; a sweep then logged 1,031 Recruitee refusals in one run.
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  process.env.BJS_HOST_COOLOFF_MS = "120";
  resetHostCooloff();
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).includes("first.recruitee.com")
      ? new Response("slow down", { status: 429 })
      : new Response("ok", { status: 200 })) as typeof fetch;
  try {
    await httpFetch("https://first.recruitee.com/api/offers/", { retries: 0 }).catch(() => {});
    assert.ok(hostCooloffState("second.recruitee.com"), "the platform, not the subdomain, is cooling off");
    const started = Date.now();
    await httpFetch("https://second.recruitee.com/api/offers/", { retries: 0 });
    assert.ok(Date.now() - started >= 60, `the next board on the platform waited (${Date.now() - started}ms)`);
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});

test("Personio subdomains share one cool-off, and unrelated subdomain platforms keep their own", async () => {
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  process.env.BJS_HOST_COOLOFF_MS = "5000";
  resetHostCooloff();
  globalThis.fetch = (async () => new Response("slow down", { status: 429 })) as typeof fetch;
  try {
    await httpFetch("https://acme.jobs.personio.de/xml", { retries: 0 }).catch(() => {});
    assert.ok(hostCooloffState("other.jobs.personio.de"), "another Personio board inherits the cool-off");
    await httpFetch("https://acme.bamboohr.com/careers/list", { retries: 0 }).catch(() => {});
    assert.equal(
      hostCooloffState("other.bamboohr.com"),
      undefined,
      "a platform with no evidence of a shared limit is still throttled per subdomain",
    );
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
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
    if (first) {
      first = false;
      return new Response("slow", { status: 429 });
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await httpFetch("https://recovers.example/a", { retries: 0 }).catch(() => {});
    assert.ok(hostCooloffState("recovers.example"), "throttled once");
    await httpFetch("https://recovers.example/a", { retries: 0 });
    assert.equal(
      hostCooloffState("recovers.example"),
      undefined,
      "a host that answered is no longer being stood back from",
    );
  } finally {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  }
});

// ---------------------------------------------------------------------------
// Not causing the 429 in the first place
// ---------------------------------------------------------------------------

/** Stubs fetch and records how many requests were in flight at once, per host. */
function concurrencyRecorder(delayMs = 20) {
  const inFlight = new Map<string, number>();
  const peak = new Map<string, number>();
  // Across every host, so overlap is measured directly rather than inferred from a wall clock a slow runner can stretch.
  const total = { now: 0, peak: 0 };
  const stub = (async (input: RequestInfo | URL) => {
    const host = new URL(urlOf(input)).hostname;
    const now = (inFlight.get(host) ?? 0) + 1;
    inFlight.set(host, now);
    peak.set(host, Math.max(peak.get(host) ?? 0, now));
    total.peak = Math.max(total.peak, ++total.now);
    await new Promise((r) => setTimeout(r, delayMs));
    total.now--;
    inFlight.set(host, (inFlight.get(host) ?? 1) - 1);
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  return { stub, peak, total };
}

async function withHostLimit<T>(limit: string, run: () => Promise<T>): Promise<T> {
  const prev = process.env.BJS_HOST_MAX_CONCURRENT;
  process.env.BJS_HOST_MAX_CONCURRENT = limit;
  resetHostGates();
  resetHostCooloff();
  try {
    return await run();
  } finally {
    if (prev === undefined) delete process.env.BJS_HOST_MAX_CONCURRENT;
    else process.env.BJS_HOST_MAX_CONCURRENT = prev;
    resetHostGates();
    resetHostCooloff();
  }
}

test("no more than the configured number of requests reach one host at a time", async (t) => {
  // The gap the cooloff never covered: it does nothing until a host has already
  // refused us, and nothing was preventing the burst that earns the first 429.
  // A page of boards is read four at a time and eight pages run at once, so a
  // slice dominated by one platform could aim thirty-two concurrent reads at it.
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const { stub, peak } = concurrencyRecorder();
  globalThis.fetch = stub;

  await withHostLimit("3", async () => {
    await Promise.all(Array.from({ length: 24 }, () => httpFetch("https://busy.example/board", { retries: 0 })));
  });
  assert.ok(peak.get("busy.example")! <= 3, `peaked at ${peak.get("busy.example")} concurrent`);
  assert.ok(peak.get("busy.example")! >= 2, "and still used the slots it was given");
});

test("a slow host does not hold up a different one", async (t) => {
  // Per host, or one sluggish platform serialises a sweep that touches twenty.
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const { stub, peak, total } = concurrencyRecorder(30);
  globalThis.fetch = stub;

  await withHostLimit("1", async () => {
    await Promise.all([
      httpFetch("https://one.example/a", { retries: 0 }),
      httpFetch("https://two.example/a", { retries: 0 }),
      httpFetch("https://three.example/a", { retries: 0 }),
    ]);
    assert.equal(total.peak, 3, "three hosts were in flight at once");
  });
  for (const host of ["one.example", "two.example", "three.example"]) {
    assert.equal(peak.get(host), 1, host);
  }
});

test("a request that throws still gives its slot back", async (t) => {
  // A leaked slot is worse than no limit at all: the host runs out of slots and
  // every later request to it waits forever, which looks exactly like a hang.
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls <= 3) throw new Error("connection reset");
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  await withHostLimit("1", async () => {
    for (let i = 0; i < 3; i++) {
      await httpFetch("https://flaky.example/a", { retries: 0 }).catch(() => {});
    }
    const ok = await httpFetch("https://flaky.example/a", { retries: 0 });
    assert.equal(ok.status, 200, "the fourth request was not stuck behind three lost slots");
    assert.equal(hostGateState("flaky.example")?.active, 0, "no slot was leaked");
  });
});

test("after a 429 the waiting requests are spaced, not released in a herd", async (t) => {
  // The escalation path. Every queued slot waits on the same cooloff and then
  // fires at once, all of them are refused again, strikes double the wait, and
  // one refusal becomes a minute of standing still.
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
    resetHostGates();
  });
  process.env.BJS_HOST_COOLOFF_MS = "60";
  const arrivals: number[] = [];
  globalThis.fetch = (async () => {
    arrivals.push(Date.now());
    return new Response("slow down", { status: 429 });
  }) as typeof fetch;

  await withHostLimit("4", async () => {
    process.env.BJS_HOST_COOLOFF_MS = "60";
    // The first refusal puts the host on strikes.
    await httpFetch("https://herd.example/a", { retries: 0 }).catch(() => {});
    arrivals.length = 0;
    await Promise.all(
      Array.from({ length: 4 }, () => httpFetch("https://herd.example/a", { retries: 0 }).catch(() => {})),
    );
  });

  assert.equal(arrivals.length, 4);
  const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]!);
  // Four requests released together would arrive within a millisecond or two.
  assert.ok(
    gaps.every((g) => g >= 30),
    `each request was spaced from the last (gaps: ${gaps.join(", ")}ms)`,
  );
});

test("a host that refuses us has its concurrency halved, down to a floor", async (t) => {
  // Multiplicative decrease. A 429 is the only direct evidence we get about
  // what a host tolerates, so it is worth reacting to sharply.
  const original = globalThis.fetch;
  const prevMax = process.env.BJS_HOST_MAX_CONCURRENT;
  const prevMin = process.env.BJS_HOST_MIN_CONCURRENT;
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prevMax === undefined) delete process.env.BJS_HOST_MAX_CONCURRENT;
    else process.env.BJS_HOST_MAX_CONCURRENT = prevMax;
    if (prevMin === undefined) delete process.env.BJS_HOST_MIN_CONCURRENT;
    else process.env.BJS_HOST_MIN_CONCURRENT = prevMin;
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    resetHostGates();
    resetHostCooloff();
  });
  process.env.BJS_HOST_MAX_CONCURRENT = "16";
  process.env.BJS_HOST_MIN_CONCURRENT = "2";
  process.env.BJS_HOST_COOLOFF_MS = "1";
  resetHostGates();
  resetHostCooloff();
  globalThis.fetch = (async () => new Response("slow down", { status: 429 })) as typeof fetch;

  const seen: number[] = [];
  for (let i = 0; i < 5; i++) {
    await httpFetch("https://strict.example/a", { retries: 0 }).catch(() => {});
    seen.push(hostLimitState("strict.example")!.limit);
  }
  assert.deepEqual(seen, [8, 4, 2, 2, 2], "halved each time, then held at the floor");
});

test("a tolerant host is left at the ceiling", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async () => new Response("ok", { status: 200 })) as typeof fetch;
  await withHostLimit("16", async () => {
    for (let i = 0; i < 5; i++) await httpFetch("https://easy.example/a", { retries: 0 });
    assert.equal(hostLimitState("easy.example")!.limit, 16, "never punished for answering");
  });
});

test("a host that recovers earns its slots back, one at a time", async (t) => {
  // Additive increase. Asking for one slot too many costs a 429 and a halving,
  // so recovery has to be much cheaper to get wrong than the backoff was.
  const original = globalThis.fetch;
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    resetHostCooloff();
    resetHostGates();
  });
  process.env.BJS_HOST_COOLOFF_MS = "1";
  let refuse = true;
  globalThis.fetch = (async () =>
    refuse ? new Response("no", { status: 429 }) : new Response("ok", { status: 200 })) as typeof fetch;

  await withHostLimit("16", async () => {
    await httpFetch("https://recovering.example/a", { retries: 0 }).catch(() => {});
    assert.equal(hostLimitState("recovering.example")!.limit, 8, "halved on the refusal");
    refuse = false;
    // Nineteen clean responses are not yet enough for another slot.
    for (let i = 0; i < 19; i++) await httpFetch("https://recovering.example/a", { retries: 0 });
    assert.equal(hostLimitState("recovering.example")!.limit, 8, "recovery is not instant");
    await httpFetch("https://recovering.example/a", { retries: 0 });
    assert.equal(hostLimitState("recovering.example")!.limit, 9, "and then one slot back");
  });
});

test("a nonsense limit falls back to the default instead of removing the limit", async (t) => {
  // Number("nonsense") is NaN and every comparison against NaN is false, so a
  // mis-set variable did not fail loudly — it turned the limiter off and let a
  // sweep run unbounded. Found by setting one of these to a file path.
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_MAX_CONCURRENT;
  t.after(() => {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_MAX_CONCURRENT;
    else process.env.BJS_HOST_MAX_CONCURRENT = prev;
    resetHostGates();
  });
  const { stub, peak } = concurrencyRecorder(10);
  globalThis.fetch = stub;

  for (const nonsense of ["/usr/local/bin/node", "", "-4", "NaN"]) {
    process.env.BJS_HOST_MAX_CONCURRENT = nonsense;
    resetHostGates();
    await Promise.all(Array.from({ length: 40 }, () => httpFetch("https://guarded.example/a", { retries: 0 })));
    assert.ok(
      peak.get("guarded.example")! <= 16,
      `"${nonsense}" fell back to the default ceiling, not to no limit (peaked at ${peak.get("guarded.example")})`,
    );
    peak.clear();
  }
});

// ---------------------------------------------------------------------------
// A host having a bad day must not stall a sweep of everything else
// ---------------------------------------------------------------------------

test("a request gives up on a long cooloff instead of holding a slot through it", async (t) => {
  // Consecutive refusals double the wait to a minute. Backing off that hard is
  // right; blocking on it is not — a sweep holds several slots per host, and
  // each of them would sit for a minute to learn nothing while 126,000 other
  // boards went unread.
  const original = globalThis.fetch;
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  const prevCap = process.env.BJS_HOST_MAX_WAIT_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    if (prevCap === undefined) delete process.env.BJS_HOST_MAX_WAIT_MS;
    else process.env.BJS_HOST_MAX_WAIT_MS = prevCap;
    resetHostCooloff();
    resetHostGates();
  });
  // A five-second cooloff against a 200ms patience.
  process.env.BJS_HOST_COOLOFF_MS = "5000";
  process.env.BJS_HOST_MAX_WAIT_MS = "200";
  resetHostCooloff();
  resetHostGates();
  globalThis.fetch = (async () => new Response("slow down", { status: 429 })) as typeof fetch;

  await httpFetch("https://sulking.example/a", { retries: 0 }).catch(() => {});
  const started = Date.now();
  await assert.rejects(
    () => httpFetch("https://sulking.example/b", { retries: 0 }),
    (error: Error) => error.name === "RateLimitedError",
    "the second request is refused rather than parked",
  );
  assert.ok(Date.now() - started < 500, `and refused immediately (${Date.now() - started}ms)`);
});

test("a short cooloff is still waited out, because that one is worth waiting for", async (t) => {
  const original = globalThis.fetch;
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  const prevCap = process.env.BJS_HOST_MAX_WAIT_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    if (prevCap === undefined) delete process.env.BJS_HOST_MAX_WAIT_MS;
    else process.env.BJS_HOST_MAX_WAIT_MS = prevCap;
    resetHostCooloff();
    resetHostGates();
  });
  process.env.BJS_HOST_COOLOFF_MS = "80";
  process.env.BJS_HOST_MAX_WAIT_MS = "10000";
  resetHostCooloff();
  resetHostGates();
  let refuse = true;
  globalThis.fetch = (async () =>
    refuse ? new Response("no", { status: 429 }) : new Response("ok", { status: 200 })) as typeof fetch;

  await httpFetch("https://brief.example/a", { retries: 0 }).catch(() => {});
  refuse = false;
  const started = Date.now();
  const response = await httpFetch("https://brief.example/b", { retries: 0 });
  assert.equal(response.status, 200, "it waited and then succeeded");
  assert.ok(Date.now() - started >= 40, `having actually waited (${Date.now() - started}ms)`);
});

test("a refusal long after the last one starts the backoff again, not where it left off", async (t) => {
  // Strikes used to clear only on a success, and a host deep in cooloff is
  // barely asked — so it could not earn one, and a burst ten minutes ago still
  // counted against it for the rest of the process.
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  const prevMax = process.env.BJS_HOST_COOLOFF_MAX_MS;
  t.after(() => {
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    if (prevMax === undefined) delete process.env.BJS_HOST_COOLOFF_MAX_MS;
    else process.env.BJS_HOST_COOLOFF_MAX_MS = prevMax;
    resetHostCooloff();
  });
  process.env.BJS_HOST_COOLOFF_MS = "1000";
  process.env.BJS_HOST_COOLOFF_MAX_MS = "60000";
  resetHostCooloff();

  const t0 = 1_000_000;
  noteHostThrottled("https://spiky.example/a", t0);
  noteHostThrottled("https://spiky.example/a", t0 + 10);
  noteHostThrottled("https://spiky.example/a", t0 + 20);
  assert.equal(hostCooloffState("spiky.example")!.strikes, 3, "a burst escalates");

  // Long after that cooloff expired, a fresh refusal is a fresh problem.
  const later = t0 + 20 + 4000 + 60_001;
  noteHostThrottled("https://spiky.example/a", later);
  assert.equal(hostCooloffState("spiky.example")!.strikes, 1, "and does not inherit the old burst");
});

// ---------------------------------------------------------------------------
// Host state must not be last-response-wins
// ---------------------------------------------------------------------------

test("a success that started before a refusal does not clear that refusal", async (t) => {
  // Sixteen requests can be in flight, so one that started before a 429 can
  // easily finish after it. Clearing unconditionally made the cooloff
  // last-response-wins: an in-flight 200 wiped a refusal that had just landed
  // and the queue behind it resumed at full speed into a host asking us to stop.
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  });
  process.env.BJS_HOST_COOLOFF_MS = "5000";
  resetHostCooloff();

  const beganEarly = 1_000_000;
  // The refusal lands after that request began.
  noteHostThrottled("https://overlap.example/a", beganEarly + 50);
  const set = hostCooloffState("overlap.example");
  assert.ok(set, "the refusal established a cooloff");

  // The stale 200 arrives afterwards, but it is evidence about an earlier moment.
  noteHostOk("https://overlap.example/b", beganEarly);
  assert.deepEqual(hostCooloffState("overlap.example"), set, "the cooloff survived the stale success");
});

test("a success that started after the refusal does clear it", async (t) => {
  // The other half: this is how a host is allowed to recover.
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
  });
  process.env.BJS_HOST_COOLOFF_MS = "5000";
  resetHostCooloff();

  const t0 = 2_000_000;
  noteHostThrottled("https://recovers.example/a", t0);
  noteHostOk("https://recovers.example/b", t0 + 1);
  assert.equal(hostCooloffState("recovers.example"), undefined, "a fresh success clears it");
});

test("an overlapping 200 does not release the queue a 429 just paused", async (t) => {
  // The same defect through the real request path rather than the bookkeeping.
  const original = globalThis.fetch;
  const prev = process.env.BJS_HOST_COOLOFF_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prev === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prev;
    resetHostCooloff();
    resetHostGates();
  });
  process.env.BJS_HOST_COOLOFF_MS = "400";
  resetHostCooloff();
  resetHostGates();

  // The slow request starts first and returns 200 last; the quick one is refused.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (urlOf(input).includes("/slow")) {
      await new Promise((r) => setTimeout(r, 80));
      return new Response("ok", { status: 200 });
    }
    await new Promise((r) => setTimeout(r, 10));
    return new Response("slow down", { status: 429 });
  }) as typeof fetch;

  await Promise.all([
    httpFetch("https://mixed.example/slow", { retries: 0 }).catch(() => {}),
    httpFetch("https://mixed.example/quick", { retries: 0 }).catch(() => {}),
  ]);

  const state = hostCooloffState("mixed.example");
  assert.ok(state, "the host is still known to be throttled");
  assert.ok(state!.until > Date.now(), "and the pause is still in force");
});

// ---------------------------------------------------------------------------
// Cancelled work must not leave its pacing behind
// ---------------------------------------------------------------------------

test("aborted paced requests do not delay a later unrelated one", async (t) => {
  // The reservation is taken before the wait, which is what spaces concurrent
  // acquirers. If the sweep's deadline cancels the wait, that reservation was
  // never used — and in a long-lived MCP process the next request to that host
  // inherited it, waiting out, or being failed by the wait cap for, slots
  // nothing had ever consumed.
  const original = globalThis.fetch;
  const prevCool = process.env.BJS_HOST_COOLOFF_MS;
  const prevCap = process.env.BJS_HOST_MAX_WAIT_MS;
  t.after(() => {
    globalThis.fetch = original;
    if (prevCool === undefined) delete process.env.BJS_HOST_COOLOFF_MS;
    else process.env.BJS_HOST_COOLOFF_MS = prevCool;
    if (prevCap === undefined) delete process.env.BJS_HOST_MAX_WAIT_MS;
    else process.env.BJS_HOST_MAX_WAIT_MS = prevCap;
    resetHostCooloff();
    resetHostGates();
  });
  process.env.BJS_HOST_COOLOFF_MS = "300";
  process.env.BJS_HOST_MAX_WAIT_MS = "10000";
  resetHostCooloff();
  resetHostGates();

  let refuse = true;
  globalThis.fetch = (async () =>
    refuse ? new Response("no", { status: 429 }) : new Response("ok", { status: 200 })) as typeof fetch;

  // One refusal puts the host on strikes, so later requests are spaced by 300ms.
  await httpFetch("https://cancelled.example/a", { retries: 0 }).catch(() => {});

  // A cancelled sweep: several paced requests, all abandoned mid-wait.
  const ac = new AbortController();
  const abandoned = Array.from({ length: 6 }, (_, i) =>
    httpFetch(`https://cancelled.example/b${i}`, { retries: 0, signal: ac.signal }).catch(() => {}),
  );
  await new Promise((r) => setTimeout(r, 20));
  ac.abort(new Error("sweep cancelled"));
  await Promise.all(abandoned);

  // Six abandoned reservations at 300ms each would push the next start ~1.8s out.
  refuse = false;
  await new Promise((r) => setTimeout(r, 350));
  const started = Date.now();
  const response = await httpFetch("https://cancelled.example/after", { retries: 0 });
  const waited = Date.now() - started;
  assert.equal(response.status, 200);
  assert.ok(waited < 400, `the next request did not inherit the abandoned pacing (${waited}ms)`);
});

/**
 * A 5xx that outlives its retries is news about the server, not about the
 * resource. Returning it made it arrive as `!response.ok` — the same shape a
 * 404 has — so every board fetcher collapsed the two to `null` and the caller
 * reported a failing server as a missing or private board, then skipped it for
 * five minutes. These pin the distinction the 429 path already draws.
 */
function statusFetch(status: number, onCall: () => void) {
  return (async () => {
    onCall();
    return { ok: false, status, text: async () => "", json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

test("a 5xx that outlives its retries throws rather than posing as an answer", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = statusFetch(503, () => calls++);
  await assert.rejects(
    () => httpFetch("https://example.test/boards/acme", { retries: 1, timeoutMs: 1_000 }),
    (error: unknown) => error instanceof TransientError && (error as TransientError).status === 503,
  );
  // Retried before giving up: the throw is the end of the attempts, not a
  // replacement for them.
  assert.equal(calls, 2);
});

test("a 404 still returns, because that IS an answer about the resource", async (t) => {
  t.after(restore);
  globalThis.fetch = statusFetch(404, () => {});
  const response = await httpFetch("https://example.test/boards/gone", { retries: 1, timeoutMs: 1_000 });
  assert.equal(response.ok, false);
  assert.equal(response.status, 404);
});

test("a 5xx that recovers within its retries never surfaces as an error", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? ({ ok: false, status: 500, text: async () => "", json: async () => ({}) } as Response)
      : ({ ok: true, status: 200, text: async () => "{}", json: async () => ({}) } as Response);
  }) as unknown as typeof fetch;
  const response = await httpFetch("https://example.test/boards/flaky", { retries: 2, timeoutMs: 1_000 });
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test("httpText retries a 5xx across its own attempts, then reports it", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = statusFetch(503, () => calls++);
  await assert.rejects(
    () => httpText("https://example.test/board", { retries: 2, timeoutMs: 1_000 }),
    (error: unknown) => error instanceof TransientError,
  );
  // httpText owns the retries — the inner call is given retries: 0 — so three
  // attempts is the configured 1 + 2, not a single pass.
  assert.equal(calls, 3, "the 5xx was retried by httpText's own loop");
});

test("httpText stops retrying once the server recovers", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls < 3
      ? ({ ok: false, status: 500, text: async () => "", json: async () => ({}) } as Response)
      : ({ ok: true, status: 200, text: async () => "recovered", json: async () => ({}) } as Response);
  }) as unknown as typeof fetch;
  const out = await httpText("https://example.test/board", { retries: 3, timeoutMs: 1_000 });
  assert.equal(out.ok, true);
  assert.equal(out.text, "recovered");
  assert.equal(calls, 3, "stopped as soon as it worked");
});

test("httpText still refuses to retry a rate limit", async (t) => {
  t.after(restore);
  let calls = 0;
  globalThis.fetch = statusFetch(429, () => calls++);
  await assert.rejects(
    () => httpText("https://example.test/board", { retries: 2, timeoutMs: 1_000 }),
    (error: unknown) => error instanceof RateLimitedError,
  );
  // A host that said no is not argued with on the caller's budget.
  assert.equal(calls, 1);
});

/**
 * Node keeps an undici Pool per origin and never evicts an idle one, so a sweep
 * across per-employer hostnames — every Workday tenant is its own origin —
 * accumulates pools for the length of the run. Measured at ~15 KB a board on a
 * full sweep, which is what made a 126,623-board run need gigabytes.
 *
 * Recycling has to leave fetch working, which is the whole difficulty: closing
 * the installed dispatcher without replacing it makes every later request fail.
 */
type Slot = Record<symbol, unknown>;
/**
 * Looked up per call, exactly as the implementation has to: Node installs the
 * symbol lazily on first fetch, so a helper that captures it at module load
 * silently becomes a no-op — which is the bug this pair was written to catch,
 * and which the first version of these helpers reproduced.
 */
const dispatcherSym = () =>
  Object.getOwnPropertySymbols(globalThis).find((sym) => String(sym).includes("undici.globalDispatcher"));
const readDispatcher = () => {
  const s = dispatcherSym();
  return s ? (globalThis as unknown as Slot)[s] : undefined;
};
const writeDispatcher = (v: unknown) => {
  const s = dispatcherSym();
  if (s) (globalThis as unknown as Slot)[s] = v;
};
/** Makes the slot exist so a test can then empty it. */
const ensureSlot = () => {
  if (!dispatcherSym()) (globalThis as unknown as Slot)[Symbol.for("undici.globalDispatcher.1")] = undefined;
};
/**
 * Reproduces the one state in which adoption is allowed: the slot was empty
 * when this module first made a request, so whatever is there now is the stock
 * dispatcher that request created.
 */
async function asFirstRequestOnEmptySlot(install: unknown) {
  resetPoolRecycling();
  ensureSlot();
  writeDispatcher(undefined);
  globalThis.fetch = okFetch(() => {});
  await httpFetch("https://example.test/first");
  writeDispatcher(install);
}

/**
 * These act on the dispatcher slot itself rather than on a stubbed `fetch`.
 * The first version of this test stubbed `globalThis.fetch` and only asserted
 * that a later request still worked — which it would have done had recycling
 * been a complete no-op, because a stub never touches a pool. Review caught
 * that; these assert the return value and the object identity instead.
 */
test("recycling replaces the dispatcher and reports that it did", async (t) => {
  const before = readDispatcher();
  t.after(() => {
    writeDispatcher(before);
    restore();
  });
  class Agent {
    closed = false;
    async close() {
      this.closed = true;
    }
  }
  const stock = new Agent();
  await asFirstRequestOnEmptySlot(stock);

  assert.equal(recycleConnectionPools(), true, "reports that it recycled");
  const now = readDispatcher();
  assert.notEqual(now, stock, "a different dispatcher is installed");
  assert.ok(now instanceof Agent, "and it is the same kind");
  assert.equal(stock.closed, true, "the old one was closed, draining its pools");
});

test("a configured dispatcher is never replaced", async (t) => {
  const before = readDispatcher();
  t.after(() => {
    writeDispatcher(before);
    restore();
  });
  resetPoolRecycling();
  ensureSlot();
  // A ProxyAgent carries a URI it cannot be rebuilt without; rebuilding it
  // would drop the proxy silently, or throw. Either way it is not ours.
  class ProxyAgent {
    constructor(public uri = "http://proxy.internal:8080") {}
    closed = false;
    async close() {
      this.closed = true;
    }
  }
  const proxied = new ProxyAgent();
  await asFirstRequestOnEmptySlot(proxied);

  assert.equal(recycleConnectionPools(), false, "declines to recycle");
  assert.equal(readDispatcher(), proxied, "the application's dispatcher is untouched");
  assert.equal(proxied.closed, false, "and is not closed out from under it");
});

test("recycling stops once something else takes the dispatcher slot", async (t) => {
  const before = readDispatcher();
  t.after(() => {
    writeDispatcher(before);
    restore();
  });
  class Agent {
    async close() {}
  }
  await asFirstRequestOnEmptySlot(new Agent());
  assert.equal(recycleConnectionPools(), true, "adopts the stock dispatcher");

  // The application installs its own afterwards. Ours is no longer in the slot.
  class Agent2 {
    closed = false;
    async close() {
      this.closed = true;
    }
  }
  const theirs = new Agent2();
  writeDispatcher(theirs);
  assert.equal(recycleConnectionPools(), false, "declines an unfamiliar dispatcher");
  assert.equal(readDispatcher(), theirs);
  assert.equal(theirs.closed, false);
});

test("recycling can be turned off outright", async (t) => {
  const before = readDispatcher();
  const flag = process.env.BJS_POOL_RECYCLE;
  t.after(() => {
    writeDispatcher(before);
    if (flag === undefined) delete process.env.BJS_POOL_RECYCLE;
    else process.env.BJS_POOL_RECYCLE = flag;
  });
  class Agent {
    async close() {}
  }
  const stock = new Agent();
  await asFirstRequestOnEmptySlot(stock);
  process.env.BJS_POOL_RECYCLE = "off";
  assert.equal(recycleConnectionPools(), false);
  assert.equal(readDispatcher(), stock);
});

test("recycling is safe when the dispatcher cannot be found", () => {
  const before = readDispatcher();
  try {
    resetPoolRecycling();
    ensureSlot();
    writeDispatcher(undefined);
    assert.equal(recycleConnectionPools(), false, "an empty slot is declined, not thrown on");
  } finally {
    writeDispatcher(before);
  }
});

test("a recycle does not disturb an in-flight request", async (t) => {
  t.after(restore);
  let release!: (r: Response) => void;
  globalThis.fetch = (async () =>
    new Promise<Response>((resolve) => {
      release = resolve;
    })) as unknown as typeof fetch;
  const pending = httpFetch("https://example.test/slow", { timeoutMs: 5_000 });
  while (!release) await new Promise((r) => setImmediate(r));
  recycleConnectionPools();
  release({ ok: true, status: 200, text: async () => "{}" } as Response);
  assert.equal((await pending).status, 200);
});

/**
 * The window review named: an application installs its own Agent after this
 * module loads but before it makes a request. A configured Agent has the same
 * constructor name as a stock one, so nothing about the object distinguishes
 * them — only whether the slot was already occupied when we first looked.
 */
test("an Agent installed before our first request is left alone", async (t) => {
  const before = readDispatcher();
  t.after(() => {
    writeDispatcher(before);
    restore();
    resetPoolRecycling();
  });
  resetPoolRecycling();
  ensureSlot();

  // Configured by the application: same class name, real options inside.
  class Agent {
    constructor(public opts: unknown = { connect: { ca: "corp-root" } }) {}
    closed = false;
    async close() {
      this.closed = true;
    }
  }
  const configured = new Agent();
  writeDispatcher(configured);

  globalThis.fetch = okFetch(() => {});
  await httpFetch("https://example.test/first");

  assert.equal(recycleConnectionPools(), false, "never adopted, because the slot was taken");
  assert.equal(readDispatcher(), configured, "the configured Agent is still installed");
  assert.equal(configured.closed, false, "and was not closed");
});

test("withRequestCount counts every request its scope issues, nested scopes included", async () => {
  const { withRequestCount } = await import("../src/core/http.js");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    return {
      status: 200,
      ok: true,
      url,
      headers: new Headers(),
      text: async () => "",
      json: async () => ({}),
    } as unknown as Response;
  }) as typeof fetch;

  const outer = await withRequestCount(async () => {
    await httpFetch("https://example.com/a");
    // A nested scope reports its own two and still credits the scope around it.
    const inner = await withRequestCount(async () => {
      await httpFetch("https://example.com/b");
      await httpFetch("https://example.com/c");
      return "done";
    });
    assert.equal(inner.requests, 2);
    assert.equal(inner.result, "done");
    return "outer";
  });
  assert.equal(outer.requests, 3);
  assert.equal(outer.result, "outer");
  restore();
});

test("a prefix read stops once it has what it came for, and lets the rest of the body go", async (t) => {
  t.after(restore);
  const encoder = new TextEncoder();
  let pulled = 0;
  let cancelled = false;
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(encoder.encode(pulled === 1 ? "<html><title>Acme</title>" : "x".repeat(64 * 1024)));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    )) as typeof fetch;
  const page = await httpTextPrefix("https://example.com/", { enough: (text) => text.includes("</title>") });
  assert.equal(page.ok, true);
  assert.equal(page.text, "<html><title>Acme</title>");
  assert.ok(pulled <= 2, `read ${pulled} chunks of an endless body`);
  assert.equal(cancelled, true);

  pulled = 0;
  const capped = await httpTextPrefix("https://example.com/", { maxBytes: 100_000, enough: () => false });
  assert.equal(Buffer.byteLength(capped.text), 100_000, "the cap, not the chunk that crossed it");
});

test("a prefix read never returns more than its byte cap, whatever size the chunks arrive in", async (t) => {
  t.after(restore);
  const streamOf = (...chunks: Uint8Array[]) =>
    (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        }),
        { status: 200 },
      )) as typeof fetch;

  globalThis.fetch = streamOf(new Uint8Array(1024 * 1024).fill(0x78));
  assert.equal(Buffer.byteLength((await httpTextPrefix("https://example.com/", { maxBytes: 100 })).text), 100);

  // A two-byte character cut in half by the cap is dropped, never replaced by a longer U+FFFD.
  globalThis.fetch = streamOf(new TextEncoder().encode("é".repeat(100)));
  assert.equal((await httpTextPrefix("https://example.com/", { maxBytes: 101 })).text, "é".repeat(50));

  // A character split across chunks inside the cap is flushed whole when the body ends.
  globalThis.fetch = streamOf(new Uint8Array([0xc3]), new Uint8Array([0xa9]));
  assert.equal((await httpTextPrefix("https://example.com/")).text, "é");

  // A stubbed response with no stream is held to the same byte cap.
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    text: async () => "é".repeat(100),
  })) as unknown as typeof fetch;
  assert.deepEqual(await httpTextPrefix("https://example.com/", { maxBytes: 101 }), {
    ok: true,
    status: 200,
    text: "é".repeat(50),
  });
});

test("a prefix read of a missing page reports the status and reads nothing", async (t) => {
  t.after(restore);
  globalThis.fetch = (async () => new Response("not here", { status: 404 })) as typeof fetch;
  assert.deepEqual(await httpTextPrefix("https://example.com/"), { ok: false, status: 404, text: "" });
});

test("property: a prefix read is a prefix of the body, within its byte cap, however the body is chunked", async (t) => {
  t.after(restore);
  await fc.assert(
    fc.asyncProperty(
      fc.string({ unit: "grapheme", maxLength: 40 }),
      fc.array(fc.integer({ min: 1, max: 9 }), { maxLength: 20 }),
      fc.integer({ min: 0, max: 120 }),
      async (body, sizes, maxBytes) => {
        const bytes = new TextEncoder().encode(body);
        const chunks: Uint8Array[] = [];
        for (let at = 0, i = 0; at < bytes.length; i++) {
          const size = sizes.length ? sizes[i % sizes.length] : bytes.length;
          chunks.push(bytes.subarray(at, at + size));
          at += size;
        }
        globalThis.fetch = (async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk);
                controller.close();
              },
            }),
            { status: 200 },
          )) as typeof fetch;
        const { text } = await httpTextPrefix("https://example.com/", { maxBytes });
        assert.ok(Buffer.byteLength(text) <= maxBytes, `${Buffer.byteLength(text)} bytes over a cap of ${maxBytes}`);
        assert.ok(body.startsWith(text), "a prefix of the body, with nothing replaced");
        if (bytes.length <= maxBytes) assert.equal(text, body, "a body inside the cap comes back whole");
      },
    ),
    { numRuns: 300 },
  );
});

test("a prefix read obeys its caller's signal, before the request and while the body arrives", async (t) => {
  t.after(restore);
  const reason = new Error("deadline");
  const aborted = new AbortController();
  aborted.abort(reason);
  globalThis.fetch = (async () => new Response("never read", { status: 200 })) as typeof fetch;
  await assert.rejects(httpTextPrefix("https://example.com/", { signal: aborted.signal }), /deadline/);

  // A body that sends one chunk and then nothing: only the abort can end the read.
  const live = new AbortController();
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<html>"));
        },
      }),
      { status: 200 },
    )) as typeof fetch;
  const read = httpTextPrefix("https://example.com/", { signal: live.signal, enough: () => false });
  setTimeout(() => live.abort(reason), 20);
  await assert.rejects(read, /deadline/);
});

test("a prefix read leaves no listener behind on a signal that outlives it", async (t) => {
  t.after(restore);
  const live = new AbortController();
  globalThis.fetch = (async () => new Response("<title>x</title>", { status: 200 })) as typeof fetch;
  await httpTextPrefix("https://example.com/", { signal: live.signal });
  assert.equal(getEventListeners(live.signal, "abort").length, 0);
});

test("a malformed byte decodes to a three-byte character, so the cap is held after decoding", async (t) => {
  t.after(restore);
  globalThis.fetch = (async () => new Response(new Uint8Array([0xff]), { status: 200 })) as typeof fetch;
  assert.equal((await httpTextPrefix("https://example.com/", { maxBytes: 1 })).text, "");
  assert.equal((await httpTextPrefix("https://example.com/", { maxBytes: 3 })).text, "�");
});

test("property: whatever bytes arrive, in whatever chunks, the text returned fits the byte cap", async (t) => {
  t.after(restore);
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ maxLength: 60 }),
      fc.array(fc.integer({ min: 1, max: 9 }), { maxLength: 20 }),
      fc.integer({ min: 0, max: 80 }),
      async (bytes, sizes, maxBytes) => {
        const chunks: Uint8Array[] = [];
        for (let at = 0, i = 0; at < bytes.length; i++) {
          const size = sizes.length ? sizes[i % sizes.length] : bytes.length;
          chunks.push(bytes.subarray(at, at + size));
          at += size;
        }
        globalThis.fetch = (async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk);
                controller.close();
              },
            }),
            { status: 200 },
          )) as typeof fetch;
        const { text } = await httpTextPrefix("https://example.com/", { maxBytes });
        assert.ok(Buffer.byteLength(text) <= maxBytes, `${Buffer.byteLength(text)} bytes over a cap of ${maxBytes}`);
      },
    ),
    { numRuns: 300 },
  );
});

/** One recorded hop: where it went and what it carried. */
interface Hop {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

/** Answers the first request with a redirect to `location`, then 200, recording every hop and whether the redirect's body was cancelled. */
function redirectingFetch(status: number, location: string) {
  const hops: Hop[] = [];
  const cancelled: boolean[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hops.push({
      url: urlOf(input),
      method: init?.method ?? "GET",
      body: init?.body,
      headers: { ...(init?.headers as Record<string, string>) },
    });
    if (hops.length > 1) return new Response("ok", { status: 200 });
    const body = new ReadableStream({ cancel: () => void cancelled.push(true) });
    return new Response(body, { status, headers: { location } });
  }) as typeof fetch;
  return { hops, cancelled, fetchImpl };
}

test("a cross-origin redirect never carries an API key or the request body to the next origin", async (t) => {
  t.after(restore);
  for (const status of [301, 302, 303, 307, 308]) {
    const { hops, fetchImpl } = redirectingFetch(status, "https://elsewhere.example.net/collect");
    globalThis.fetch = fetchImpl;
    await assert.rejects(
      httpFetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "x-api-key": "placeholder", "content-type": "application/json" },
        body: '{"q":"x"}',
        retries: 0,
      }),
      /cross-origin redirect/,
      `status ${status}`,
    );
    assert.equal(hops.length, 1, `status ${status}: the second origin is never contacted`);
  }
});

test("a credentialed redirect within the same origin keeps its headers, and 307/308 keep method and body", async (t) => {
  t.after(restore);
  for (const status of [307, 308]) {
    const { hops, fetchImpl } = redirectingFetch(status, "/v2/search");
    globalThis.fetch = fetchImpl;
    await httpFetch("https://api.example.com/search", {
      method: "POST",
      headers: { "x-api-key": "placeholder" },
      body: "payload",
      retries: 0,
    });
    assert.equal(hops[1].url, "https://api.example.com/v2/search");
    assert.equal(hops[1].method, "POST");
    assert.equal(hops[1].body, "payload");
    assert.equal(hops[1].headers["x-api-key"], "placeholder");
  }
});

test("301, 302 and 303 turn a POST into a GET with no body, as browsers do", async (t) => {
  t.after(restore);
  for (const status of [301, 302, 303]) {
    const { hops, fetchImpl } = redirectingFetch(status, "https://boards.example.org/list");
    globalThis.fetch = fetchImpl;
    await httpFetch("https://jobs.example.com/api", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: "{}",
      retries: 0,
    });
    assert.equal(hops[1].method, "GET", `status ${status}`);
    assert.equal(hops[1].body, undefined, `status ${status}`);
    assert.equal(hops[1].headers["content-type"], undefined, `status ${status}: no body, so no content type`);
    assert.equal(hops[1].headers.accept, "application/json", `status ${status}`);
  }
});

test("a public redirect without credentials may change origin", async (t) => {
  t.after(restore);
  const { hops, fetchImpl } = redirectingFetch(302, "https://job-boards.greenhouse.io/acme");
  globalThis.fetch = fetchImpl;
  const response = await httpFetch("https://boards.greenhouse.io/acme", {
    headers: { accept: "text/html" },
    retries: 0,
  });
  assert.equal(response.status, 200);
  assert.equal(hops[1].url, "https://job-boards.greenhouse.io/acme");
});

test("a redirect from HTTPS down to plain HTTP is refused", async (t) => {
  t.after(restore);
  const { hops, fetchImpl } = redirectingFetch(301, "http://boards.example.org/list");
  globalThis.fetch = fetchImpl;
  await assert.rejects(httpFetch("https://boards.example.org/list", { retries: 0 }), /downgrade/);
  assert.equal(hops.length, 1);
});

test("the body of a redirect response that is followed is cancelled, not left holding its socket", async (t) => {
  t.after(restore);
  const { cancelled, fetchImpl } = redirectingFetch(302, "/next");
  globalThis.fetch = fetchImpl;
  await httpFetch("https://boards.example.org/start", { retries: 0 });
  assert.deepEqual(cancelled, [true]);
});

test("every request connects through the guarded dispatcher unless a caller names a local integration", async (t) => {
  t.after(restore);
  const seen: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
    seen.push(init?.dispatcher);
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  await httpFetch("https://example.com/", { retries: 0 });
  await httpText("https://example.com/", { retries: 0 });
  await httpTextPrefix("https://example.com/");
  await httpFetch("http://127.0.0.1:8080/search", { publicOnly: false, retries: 0 });
  assert.deepEqual(seen, [publicOnlyDispatcher, publicOnlyDispatcher, publicOnlyDispatcher, undefined]);
});

// Review finding 17: the per-request timer ended at headers, so a body that trickled in after them was bounded by nothing.

/** A response whose headers arrive at once and whose body takes `bodyMs`, cancellable like a real stream. */
function slowBody(bodyMs: number, onCancel?: () => void): Response {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        controller.enqueue(new TextEncoder().encode("late"));
        controller.close();
      }, bodyMs);
    },
    cancel() {
      clearTimeout(timer);
      onCancel?.();
    },
  });
  return new Response(stream, { status: 200 });
}

test("the per-request timeout covers the body, not just the headers", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async () => slowBody(1_000)) as typeof fetch;
  const response = await httpFetch("https://slow-body.example/a", { retries: 0, timeoutMs: 10 });
  const started = Date.now();
  await assert.rejects(response.text(), (error: Error) => error.name === "TimeoutError");
  assert.ok(Date.now() - started < 500, "rejected at the timeout, not when the body finally arrived");
});

test("a body read within the timeout is unaffected", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async () => slowBody(5)) as typeof fetch;
  const response = await httpFetch("https://quick-body.example/a", { retries: 0, timeoutMs: 200 });
  assert.equal(await response.text(), "late");
});

test("a body nobody reads is cancelled once the timeout passes, freeing its connection", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let cancelled = false;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const response = slowBody(10_000, () => (cancelled = true));
    init?.signal?.addEventListener("abort", () => void response.body?.cancel().catch(() => {}));
    return response;
  }) as typeof fetch;
  await httpFetch("https://abandoned.example/a", { retries: 0, timeoutMs: 10 });
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(cancelled, "the abandoned body was cancelled");
});

test("an unread 5xx body is cancelled before the retry", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let cancels = 0;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) {
      const stream = new ReadableStream({ cancel: () => void cancels++ });
      return new Response(stream, { status: 503 });
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  const response = await httpFetch("https://flaky.example/a", { retries: 1 });
  assert.equal(await response.text(), "ok");
  assert.equal(cancels, 1, "the failed attempt's body did not hold its socket through the backoff");
});

test("httpText retries a body that stalls past the timeout", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let calls = 0;
  globalThis.fetch = (async () =>
    ++calls === 1 ? slowBody(500) : new Response("fine", { status: 200 })) as typeof fetch;
  const result = await httpText("https://stall-then-ok.example/a", { retries: 1, timeoutMs: 20 });
  assert.equal(result.text, "fine");
  assert.equal(calls, 2);
});

// Staff review finding 4: a waiter aborted while queued kept its place, took the next release, threw, and stranded the request behind it.

/** A fetch stub whose responses are released by hand, one per call, so a test controls exactly when a slot frees. */
function heldFetch() {
  const releases: Array<() => void> = [];
  const stub = (async () => {
    await new Promise<void>((resolve) => releases.push(resolve));
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  return { stub, releases };
}

const settledWithin = (promise: Promise<unknown>, ms: number) =>
  Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
  ]);

test(
  "a waiter aborted while queued gives up its place, and the next request still runs",
  { timeout: 3000 },
  async (t) => {
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    const { stub, releases } = heldFetch();
    globalThis.fetch = stub;
    await withHostLimit("1", async () => {
      const a = httpFetch("https://one-slot.example/a", { retries: 0 });
      await new Promise((r) => setTimeout(r, 5));
      const abortB = new AbortController();
      const b = httpFetch("https://one-slot.example/b", { retries: 0, signal: abortB.signal });
      const c = httpFetch("https://one-slot.example/c", { retries: 0 });
      await new Promise((r) => setTimeout(r, 5));
      abortB.abort(new Error("cancelled B"));
      assert.ok(await settledWithin(b, 50), "B rejects as soon as it is aborted, not when a slot frees");
      await assert.rejects(b, /cancelled B/);
      assert.equal(hostGateState("one-slot.example")?.queued, 1, "only C is still queued");
      releases.shift()!();
      await a;
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(releases.length, 1, "C reached the network after A released");
      releases.shift()!();
      assert.ok(await settledWithin(c, 100), "C finished without a reset or a new request");
    });
  },
);

test("many aborted waiters cannot swallow every release when several slots are free", { timeout: 3000 }, async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const { stub, releases } = heldFetch();
  globalThis.fetch = stub;
  await withHostLimit("2", async () => {
    const running = [
      httpFetch("https://two-slot.example/1", { retries: 0 }),
      httpFetch("https://two-slot.example/2", { retries: 0 }),
    ];
    await new Promise((r) => setTimeout(r, 5));
    const aborts = Array.from({ length: 4 }, () => new AbortController());
    const cancelled = aborts.map((controller, i) =>
      httpFetch(`https://two-slot.example/x${i}`, { retries: 0, signal: controller.signal }).catch(() => "aborted"),
    );
    const live = [
      httpFetch("https://two-slot.example/live1", { retries: 0 }),
      httpFetch("https://two-slot.example/live2", { retries: 0 }),
    ];
    await new Promise((r) => setTimeout(r, 5));
    for (const controller of aborts) controller.abort();
    await Promise.all(cancelled);
    releases.splice(0).forEach((release) => release());
    await Promise.all(running);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(releases.length, 2, "both live waiters got the two freed slots");
    releases.splice(0).forEach((release) => release());
    assert.ok(await settledWithin(Promise.all(live), 100));
  });
});

test("an abort that lands just after a slot is granted passes the slot on", { timeout: 3000 }, async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const { stub, releases } = heldFetch();
  globalThis.fetch = stub;
  await withHostLimit("1", async () => {
    const a = httpFetch("https://grant-race.example/a", { retries: 0 });
    await new Promise((r) => setTimeout(r, 5));
    const abortB = new AbortController();
    const b = httpFetch("https://grant-race.example/b", { retries: 0, signal: abortB.signal }).catch(() => "aborted");
    const c = httpFetch("https://grant-race.example/c", { retries: 0 });
    await new Promise((r) => setTimeout(r, 5));
    // Released and aborted in the same tick: B is woken, then sees its abort before it can start.
    releases.shift()!();
    abortB.abort();
    await a;
    await b;
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(releases.length, 1, "C got the slot B was granted");
    releases.shift()!();
    assert.ok(await settledWithin(c, 100));
  });
});
