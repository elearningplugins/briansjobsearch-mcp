import { log } from "../log.js";
import { BraveProvider } from "./brave.js";
import { BraveApiProvider } from "./braveApi.js";
import { ChromeProvider, DEFAULT_CDP_ENDPOINT } from "./chrome.js";
import { DuckDuckGoProvider } from "./duckduckgo.js";
import { FallbackProvider } from "./fallback.js";
import { OpenSerpProvider, DEFAULT_OPENSERP_ENDPOINT } from "./openserp.js";
import { SearxngProvider, DEFAULT_SEARXNG_ENDPOINT } from "./searxng.js";
import { SerperProvider } from "./serper.js";
import type { SearchProvider } from "./types.js";

export type { SearchProvider } from "./types.js";
export { BraveProvider } from "./brave.js";
export { BraveApiProvider } from "./braveApi.js";
export { ChromeProvider, DEFAULT_CDP_ENDPOINT } from "./chrome.js";
export { DuckDuckGoProvider } from "./duckduckgo.js";
export { FallbackProvider } from "./fallback.js";
export { OpenSerpProvider, DEFAULT_OPENSERP_ENDPOINT } from "./openserp.js";
export { SearxngProvider, DEFAULT_SEARXNG_ENDPOINT } from "./searxng.js";
export { SerperProvider } from "./serper.js";

/**
 * Picks a discovery provider, best first:
 *
 * 1. The official Brave Search API, when BRAVE_API_KEY is set. `site:` and a
 *    rolling `freshness` window are first-class, Brave runs its own index so it
 *    is not the traffic Google challenges, and the free tier covers a full
 *    validation sweep several times over. This is the one to use.
 * 2. A self-hosted SearXNG instance. Also keyless, and it takes a real
 *    time_range filter while fanning out across many engines at once, which
 *    spreads the load that gets a single-engine scraper blocked.
 * 3. A self-hosted OpenSERP instance. It drives its own headless browser in its
 *    own process, needs no key, and returns up to 100 organic results per
 *    query — the best recall of the lot, and it never touches the user's
 *    browser window.
 * 4. A local Chrome over the DevTools Protocol. Also a real SERP, but it
 *    borrows a browser the user may be working in, and one page of results.
 * 5. serper.dev, when SERPER_API_KEY is set.
 * 6. A paced Brave -> DuckDuckGo scrape, which works but degrades under load.
 *
 * Force one with
 * BJS_SEARCH_PROVIDER=brave-api|searxng|openserp|chrome|serper|scrape.
 */
export async function createProviderAsync(
  env: NodeJS.ProcessEnv = process.env,
): Promise<SearchProvider> {
  const forced = env.BJS_SEARCH_PROVIDER?.trim().toLowerCase();
  const openSerpEndpoint = env.BJS_OPENSERP_ENDPOINT?.trim() || DEFAULT_OPENSERP_ENDPOINT;
  const searxngEndpoint = env.BJS_SEARXNG_ENDPOINT?.trim() || DEFAULT_SEARXNG_ENDPOINT;
  const endpoint = env.BJS_CDP_ENDPOINT?.trim() || DEFAULT_CDP_ENDPOINT;
  const engine = env.BJS_SEARCH_ENGINE?.trim() || "google";
  const key = env.SERPER_API_KEY?.trim();
  const braveKey = env.BRAVE_API_KEY?.trim() || env.BRAVE_SEARCH_API_KEY?.trim();

  if (forced === "brave-api" || (!forced && braveKey)) {
    if (!braveKey) throw new Error("BJS_SEARCH_PROVIDER=brave-api needs BRAVE_API_KEY");
    log.info("search provider: brave search api");
    return new BraveApiProvider(braveKey);
  }
  if (forced === "searxng" || (!forced && (await SearxngProvider.isAvailable(searxngEndpoint)))) {
    log.info(`search provider: searxng via ${searxngEndpoint}`);
    return new SearxngProvider(searxngEndpoint, env.BJS_SEARXNG_ENGINES?.trim() || undefined);
  }
  if (forced === "openserp" || (!forced && (await OpenSerpProvider.isAvailable(openSerpEndpoint)))) {
    log.info(`search provider: openserp (${engine}) via ${openSerpEndpoint}`);
    return new OpenSerpProvider(openSerpEndpoint, engine);
  }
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
    "search provider: brave -> duckduckgo scrape. For much better results run " +
      "OpenSERP (see README), start a debuggable Chrome, or set SERPER_API_KEY.",
  );
  return new FallbackProvider([new BraveProvider(), new DuckDuckGoProvider()]);
}

/** Synchronous fallback for callers that cannot await provider selection. */
export function createProvider(env: NodeJS.ProcessEnv = process.env): SearchProvider {
  const braveKey = env.BRAVE_API_KEY?.trim() || env.BRAVE_SEARCH_API_KEY?.trim();
  if (braveKey) return new BraveApiProvider(braveKey);
  const key = env.SERPER_API_KEY?.trim();
  if (key) return new SerperProvider(key);
  return new FallbackProvider([new BraveProvider(), new DuckDuckGoProvider()]);
}
