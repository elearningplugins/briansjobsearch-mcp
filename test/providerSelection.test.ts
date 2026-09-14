import test from "node:test";
import assert from "node:assert/strict";

import { createProviderAsync } from "../src/providers/index.js";
import { urlOf } from "./helpers/urlOf.js";

/** An endpoint that is definitely not listening, so Chrome detection fails fast. */
const NO_CHROME = { BJS_CDP_ENDPOINT: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const realFetch = globalThis.fetch;

test.beforeEach(() => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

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
  await assert.rejects(() => createProviderAsync({ ...NO_CHROME, BJS_SEARCH_PROVIDER: "serper" }), /SERPER_API_KEY/);
});

test("the scraping chain is paced by its most fragile member", async () => {
  const provider = await createProviderAsync({ ...NO_CHROME });
  assert.equal(provider.concurrency, 1);
  assert.ok((provider.minIntervalMs ?? 0) >= 1_500);
});

test("shouldAutoDetectChromeCdp is false in MCP stdio mode", async () => {
  const { shouldAutoDetectChromeCdp } = await import("../src/providers/index.js");
  assert.equal(shouldAutoDetectChromeCdp({ BJS_MCP_STDIO: "1" }), false);
  assert.equal(shouldAutoDetectChromeCdp({ BJS_MCP_STDIO: "true" }), false);
  assert.equal(shouldAutoDetectChromeCdp({}), true);
  assert.equal(shouldAutoDetectChromeCdp({ BJS_SEARCH_PROVIDER: "chrome" }), true);
});

test("MCP stdio rejects forced browser search backends", async () => {
  await assert.rejects(
    () => createProviderAsync({ ...NO_CHROME, BJS_MCP_STDIO: "1", BJS_SEARCH_PROVIDER: "chrome" }),
    /Browser-based search is disabled in the MCP server/,
  );
  await assert.rejects(
    () => createProviderAsync({ ...NO_CHROME, BJS_MCP_STDIO: "1", BJS_SEARCH_PROVIDER: "openserp" }),
    /Browser-based search is disabled in the MCP server/,
  );
});

test("MCP stdio mode does not auto-select chrome when CDP is listening", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(urlOf(input));
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const provider = await createProviderAsync({ BJS_MCP_STDIO: "1" });
  assert.doesNotMatch(provider.name, /^chrome:/);
  assert.equal(
    urls.some((url) => url.endsWith("/json/version")),
    false,
  );
});
