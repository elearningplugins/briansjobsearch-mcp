import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { SearxngProvider, timeRangeFor } from "../src/providers/searxng.js";
import { createProviderAsync } from "../src/providers/index.js";
import type { DiscoveryQuery } from "../src/core/queries.js";
import { urlOf } from "./helpers/urlOf.js";

const QUERY: DiscoveryQuery = {
  query: '"Product Manager" site:greenhouse.io remote',
  source: "greenhouse",
  role: "Product Manager",
  freshnessHours: 24,
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(status: number, body: unknown) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen.push(urlOf(input));
    return {
      status,
      ok: status >= 200 && status < 300,
      url: urlOf(input),
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as Response;
  }) as typeof fetch;
  return seen;
}

test("a 24h window asks for time_range=day", () => {
  assert.equal(timeRangeFor(1), "day");
  assert.equal(timeRangeFor(24), "day");
});

test("windows SearXNG cannot express widen rather than narrow", () => {
  // There is no `week`; narrowing to `day` would silently lose real postings.
  assert.equal(timeRangeFor(72), "month");
  assert.equal(timeRangeFor(24 * 200), "year");
  assert.equal(timeRangeFor(24 * 400), null);
});

test("the query, json format and recency filter all reach the instance", async () => {
  const seen = stub(200, { results: [] });
  await new SearxngProvider("http://127.0.0.1:8080").search(QUERY);
  const url = new URL(seen[0]);
  assert.equal(url.pathname, "/search");
  assert.equal(url.searchParams.get("q"), QUERY.query);
  assert.equal(url.searchParams.get("format"), "json");
  assert.equal(url.searchParams.get("time_range"), "day");
});

test("an engine subset is passed through when configured", async () => {
  const seen = stub(200, { results: [] });
  await new SearxngProvider("http://127.0.0.1:8080", "google,brave").search(QUERY);
  assert.equal(new URL(seen[0]).searchParams.get("engines"), "google,brave");
});

test("results are mapped from SearXNG's shape", async () => {
  stub(200, {
    results: [
      { url: "https://job-boards.greenhouse.io/acme/jobs/1", title: "PM", content: "A job." },
      { title: "no url" },
    ],
  });
  const hits = await new SearxngProvider().search(QUERY);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].snippet, "A job.");
  assert.equal(hits[0].source, "greenhouse");
});

test("a 403 explains the settings.yml fix rather than failing silently", async () => {
  stub(403, {});
  await assert.rejects(() => new SearxngProvider().search(QUERY), /add `- json` to `formats:`/);
});

test("a 429 is a RateLimitedError so the pacer stands down", async () => {
  stub(429, {});
  await assert.rejects(() => new SearxngProvider().search(QUERY), /rate limited/i);
});

test("it is chosen over a browser or scraping when reachable", async () => {
  const seen = stub(200, { results: [] });
  const provider = await createProviderAsync({
    BJS_SEARXNG_ENDPOINT: "http://127.0.0.1:8080",
    BJS_CDP_ENDPOINT: "http://127.0.0.1:9",
    BJS_OPENSERP_ENDPOINT: "http://127.0.0.1:9",
  });
  assert.equal(provider.name, "searxng");
  assert.ok(seen.some((u) => u.includes("/healthz")));
});

test("a Brave key still outranks it", async () => {
  stub(200, { results: [] });
  const provider = await createProviderAsync({
    BRAVE_API_KEY: "k",
    BJS_SEARXNG_ENDPOINT: "http://127.0.0.1:8080",
  });
  assert.equal(provider.name, "brave-api");
});
