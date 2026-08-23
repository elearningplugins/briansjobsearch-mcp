import test from "node:test";
import assert from "node:assert/strict";

import { createProviderAsync } from "../src/providers/index.js";

/** An endpoint that is definitely not listening, so Chrome detection fails fast. */
const NO_CHROME = { BJS_CDP_ENDPOINT: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;

test("serper is chosen over scraping when a key is present", async () => {
  const provider = await createProviderAsync({ ...NO_CHROME, SERPER_API_KEY: "test-key" });
  assert.equal(provider.name, "serper");
});

test("scraping is the last resort", async () => {
  const provider = await createProviderAsync({ ...NO_CHROME });
  assert.equal(provider.name, "brave+duckduckgo");
});

test("BJS_SEARCH_PROVIDER=chrome forces the browser even without detection", async () => {
  const provider = await createProviderAsync({ ...NO_CHROME, BJS_SEARCH_PROVIDER: "chrome" });
  assert.match(provider.name, /^chrome:/);
});

test("the forced browser provider honours the chosen engine", async () => {
  const provider = await createProviderAsync({
    ...NO_CHROME,
    BJS_SEARCH_PROVIDER: "chrome",
    BJS_SEARCH_ENGINE: "bing",
  });
  assert.equal(provider.name, "chrome:bing");
});

test("forcing serper without a key is an error, not a silent downgrade", async () => {
  await assert.rejects(
    () => createProviderAsync({ ...NO_CHROME, BJS_SEARCH_PROVIDER: "serper" }),
    /SERPER_API_KEY/,
  );
});

test("the scraping chain is paced by its most fragile member", async () => {
  const provider = await createProviderAsync({ ...NO_CHROME });
  assert.equal(provider.concurrency, 1);
  assert.ok((provider.minIntervalMs ?? 0) >= 1_500);
});
