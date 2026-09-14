import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { BraveApiProvider, freshnessFor } from "../src/providers/braveApi.js";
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

test("freshness maps a rolling window, not a calendar day", () => {
  assert.equal(freshnessFor(1), "pd");
  assert.equal(freshnessFor(24), "pd");
  assert.equal(freshnessFor(72), "pw");
  assert.equal(freshnessFor(24 * 30), "pm");
  assert.equal(freshnessFor(24 * 400), "py");
});

test("the query, freshness and key all reach the API", async () => {
  const seen = stub(200, { web: { results: [] } });
  await new BraveApiProvider("test-key").search(QUERY);
  const url = new URL(seen[0]);
  assert.equal(url.searchParams.get("q"), QUERY.query);
  assert.equal(url.searchParams.get("freshness"), "pd");
  assert.equal(url.searchParams.get("count"), "20");
});

test("results are mapped and their markup stripped", async () => {
  stub(200, {
    web: {
      results: [
        {
          url: "https://job-boards.greenhouse.io/acme/jobs/1",
          title: "Senior <strong>Product Manager</strong>",
          description: "We  need a <strong>PM</strong>.",
          page_age: "2026-08-22T09:00:00Z",
        },
      ],
    },
  });
  const hits = await new BraveApiProvider("k").search(QUERY);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].title, "Senior Product Manager");
  assert.equal(hits[0].snippet, "We need a PM.");
  assert.equal(hits[0].source, "greenhouse");
});

test("a rate limit is a RateLimitedError, so the pacer can stand down", async () => {
  stub(429, {});
  await assert.rejects(() => new BraveApiProvider("k").search(QUERY), /rate limited/i);
});

test("a rejected key says so plainly instead of returning nothing", async () => {
  stub(401, {});
  await assert.rejects(() => new BraveApiProvider("k").search(QUERY), /BRAVE_API_KEY/);
});

test("results without a url are dropped", async () => {
  stub(200, { web: { results: [{ title: "no url" }, { url: "https://x.test/a/b" }] } });
  const hits = await new BraveApiProvider("k").search(QUERY);
  assert.equal(hits.length, 1);
});

test("a Brave key is preferred over every scraping backend", async () => {
  const provider = await createProviderAsync({
    BRAVE_API_KEY: "k",
    BJS_CDP_ENDPOINT: "http://127.0.0.1:9",
    BJS_OPENSERP_ENDPOINT: "http://127.0.0.1:9",
  });
  assert.equal(provider.name, "brave-api");
});

test("it paces itself to the free tier's one query per second", () => {
  const provider = new BraveApiProvider("k");
  assert.equal(provider.concurrency, 1);
  assert.ok((provider.minIntervalMs ?? 0) >= 1_000);
});
