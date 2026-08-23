import { log } from "../log.js";
import { BraveProvider } from "./brave.js";
import { ChromeProvider, DEFAULT_CDP_ENDPOINT } from "./chrome.js";
import { DuckDuckGoProvider } from "./duckduckgo.js";
import { FallbackProvider } from "./fallback.js";
import { SerperProvider } from "./serper.js";
import type { SearchProvider } from "./types.js";

export type { SearchProvider } from "./types.js";
export { BraveProvider } from "./brave.js";
export { ChromeProvider, DEFAULT_CDP_ENDPOINT } from "./chrome.js";
export { DuckDuckGoProvider } from "./duckduckgo.js";
export { FallbackProvider } from "./fallback.js";
export { SerperProvider } from "./serper.js";

/**
 * Picks a discovery provider, best first:
 *
 * 1. A real local Chrome over the DevTools Protocol, when one is listening.
 *    A browser gets the real SERP — Google included — instead of the
 *    challenge page that HTML endpoints serve to obvious automation.
 * 2. serper.dev, when SERPER_API_KEY is set.
 * 3. A paced Brave -> DuckDuckGo scrape, which works but degrades under load.
 *
 * Set BJS_SEARCH_PROVIDER to force one of `chrome`, `serper`, or `scrape`.
 */
export async function createProviderAsync(
  env: NodeJS.ProcessEnv = process.env,
): Promise<SearchProvider> {
  const forced = env.BJS_SEARCH_PROVIDER?.trim().toLowerCase();
  const endpoint = env.BJS_CDP_ENDPOINT?.trim() || DEFAULT_CDP_ENDPOINT;
  const engine = env.BJS_SEARCH_ENGINE?.trim() || "google";
  const key = env.SERPER_API_KEY?.trim();

  if (forced === "chrome" || (!forced && (await ChromeProvider.isAvailable(endpoint)))) {
    log.info(`search provider: chrome (${engine}) via ${endpoint}`);
    return new ChromeProvider(endpoint, engine);
  }
  if (forced === "serper" || (!forced && key)) {
    if (!key) throw new Error("BJS_SEARCH_PROVIDER=serper needs SERPER_API_KEY");
    log.info("search provider: serper");
    return new SerperProvider(key);
  }

  log.info(
    "search provider: brave -> duckduckgo scrape. For much better results, start a " +
      "debuggable Chrome (see README) or set SERPER_API_KEY.",
  );
  return new FallbackProvider([new BraveProvider(), new DuckDuckGoProvider()]);
}

/** Synchronous fallback for callers that cannot await provider selection. */
export function createProvider(env: NodeJS.ProcessEnv = process.env): SearchProvider {
  const key = env.SERPER_API_KEY?.trim();
  if (key) return new SerperProvider(key);
  return new FallbackProvider([new BraveProvider(), new DuckDuckGoProvider()]);
}
