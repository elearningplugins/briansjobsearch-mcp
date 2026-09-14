import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { RequestCache, cacheTtlFromEnv } from "../src/core/requestCache.js";

const ok = (text: string) => ({ status: 200, ok: true, text });
const bad = (status: number) => ({ status, ok: false, text: "" });

/** A fetcher that counts calls and resolves only when released. */
function deferred(body = "x") {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let calls = 0;
  return {
    calls: () => calls,
    release,
    fetcher: async () => {
      calls++;
      await gate;
      return ok(body);
    },
  };
}

test("in-flight requests are coalesced even with reuse disabled", async () => {
  const cache = new RequestCache(0);
  const d = deferred();

  // Five concurrent callers, as the salary pass produces.
  const all = Promise.all([1, 2, 3, 4, 5].map(() => cache.run("k", d.fetcher)));
  d.release();
  const results = await all;

  assert.equal(d.calls(), 1, "one network request for five callers");
  assert.equal(cache.getStats().coalesced, 4);
  for (const r of results) assert.equal(r.text, "x");
});

test("with reuse disabled, a later request refetches", async () => {
  const cache = new RequestCache(0);
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return ok("v");
  };

  await cache.run("k", fetcher, 1_000);
  await cache.run("k", fetcher, 1_001);
  assert.equal(calls, 2, "no TTL means no reuse");
  assert.equal(cache.getStats().ttlHits, 0);
});

test("TTL boundaries: reused inside the window, refetched outside it", async () => {
  // Each row: ttl, elapsed, whether a second call should hit the network.
  const cases: Array<[number, number, boolean]> = [
    [60_000, 0, false],
    [60_000, 59_999, false],
    [60_000, 60_000, true], // exactly at the boundary is stale
    [60_000, 60_001, true],
    [600_000, 300_000, false],
    [600_000, 900_000, true],
    [3_600_000, 1_800_000, false],
  ];

  for (const [ttl, elapsed, shouldFetch] of cases) {
    const cache = new RequestCache(ttl);
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return ok("v");
    };

    await cache.run("k", fetcher, 0);
    await cache.run("k", fetcher, elapsed);
    assert.equal(
      calls,
      shouldFetch ? 2 : 1,
      `ttl=${ttl} elapsed=${elapsed} expected ${shouldFetch ? "refetch" : "reuse"}`,
    );
  }
});

test("a failed response is never retained", async () => {
  for (const status of [404, 429, 500]) {
    const cache = new RequestCache(600_000);
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return bad(status);
    };

    await cache.run("k", fetcher, 0);
    await cache.run("k", fetcher, 1_000);
    assert.equal(calls, 2, `a ${status} must not be cached`);
  }
});

test("a thrown request is never retained, and does not poison later calls", async () => {
  const cache = new RequestCache(600_000);
  let calls = 0;
  const fetcher = async () => {
    calls++;
    if (calls === 1) throw new Error("network down");
    return ok("recovered");
  };

  await assert.rejects(() => cache.run("k", fetcher, 0));
  const second = await cache.run("k", fetcher, 1);
  assert.equal(second.text, "recovered");
});

test("different keys never share a response", async () => {
  const cache = new RequestCache(600_000);
  const a = await cache.run("a", async () => ok("A"), 0);
  const b = await cache.run("b", async () => ok("B"), 0);
  assert.equal(a.text, "A");
  assert.equal(b.text, "B");
});

test("the store is bounded, evicting oldest first", async () => {
  const cache = new RequestCache(600_000, 10);
  for (let i = 0; i < 25; i++) await cache.run(`k${i}`, async () => ok(String(i)), i);

  // The oldest key must have been evicted, so it refetches.
  let refetched = false;
  await cache.run(
    "k0",
    async () => {
      refetched = true;
      return ok("0");
    },
    26,
  );
  assert.equal(refetched, true);
});

test("the TTL comes from the environment, defaulting to no reuse", () => {
  assert.equal(cacheTtlFromEnv({}), 0);
  assert.equal(cacheTtlFromEnv({ BJS_CACHE_TTL_MS: "600000" }), 600_000);
  assert.equal(cacheTtlFromEnv({ BJS_CACHE_TTL_MS: "0" }), 0);
  // Nonsense must not silently enable reuse.
  assert.equal(cacheTtlFromEnv({ BJS_CACHE_TTL_MS: "-1" }), 0);
  assert.equal(cacheTtlFromEnv({ BJS_CACHE_TTL_MS: "soon" }), 0);
});

test("property: a cache never invents or alters a response", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 20 }),
      fc.constantFrom(0, 1_000, 60_000, 600_000),
      async (keys, ttl) => {
        const cache = new RequestCache(ttl);
        for (const [i, key] of keys.entries()) {
          const got = await cache.run(key, async () => ok(`body:${key}`), i * 100);
          // Whatever the TTL, a caller must get its own key's body back.
          assert.equal(got.text, `body:${key}`);
        }
      },
    ),
    { numRuns: 40 },
  );
});

test("property: fetches never exceed requests, and accounting adds up", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("x", "y"), { minLength: 1, maxLength: 15 }),
      fc.constantFrom(0, 5_000, 300_000),
      async (keys, ttl) => {
        const cache = new RequestCache(ttl);
        for (const [i, key] of keys.entries()) await cache.run(key, async () => ok("v"), i * 1_000);

        const s = cache.getStats();
        assert.equal(s.requests, keys.length);
        assert.equal(s.requests, s.fetches + s.coalesced + s.ttlHits);
        assert.ok(s.fetches <= s.requests);
        // With reuse off, every sequential request must reach the network.
        if (ttl === 0) assert.equal(s.fetches, keys.length);
      },
    ),
    { numRuns: 40 },
  );
});
