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
 *
 * When the process is the MCP stdio server (`BJS_MCP_STDIO=1`, set at startup),
 * browser-based search backends (Chrome CDP and OpenSERP) are disabled entirely.
 * Use plan_search + the host's web search, or an API/metasearch backend.
 */
export function isMcpStdio(env: NodeJS.ProcessEnv): boolean {
  const mcp = (env.BJS_MCP_STDIO ?? "").trim().toLowerCase();
  return mcp === "1" || mcp === "true" || mcp === "yes";
}

const MCP_BROWSER_SEARCH_ERROR =
  "Browser-based search is disabled in the MCP server (Chrome CDP and OpenSERP). " +
  "Use plan_search with your host's web search, or set BRAVE_API_KEY / SERPER_API_KEY / BJS_SEARXNG_ENDPOINT.";

/** A local backend is probed only once configured: probing default ports attached a plain CLI search to whatever debug browser or dev server happened to be listening. */
function configured(env: NodeJS.ProcessEnv, name: string): boolean {
  return Boolean(env[name]?.trim());
}

export function shouldAutoDetectChromeCdp(env: NodeJS.ProcessEnv): boolean {
  if (isMcpStdio(env)) return false;
  const forced = env.BJS_SEARCH_PROVIDER?.trim().toLowerCase();
  if (forced) return forced === "chrome";
  return configured(env, "BJS_CDP_ENDPOINT");
}

function rejectBrowserSearchInMcp(env: NodeJS.ProcessEnv, forced: string | undefined): void {
  if (!isMcpStdio(env)) return;
  if (forced === "chrome" || forced === "openserp") {
    throw new Error(MCP_BROWSER_SEARCH_ERROR);
  }
}

export async function createProviderAsync(env: NodeJS.ProcessEnv = process.env): Promise<SearchProvider> {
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
  if (
    forced === "searxng" ||
    (!forced && configured(env, "BJS_SEARXNG_ENDPOINT") && (await SearxngProvider.isAvailable(searxngEndpoint)))
  ) {
    log.info(`search provider: searxng via ${searxngEndpoint}`);
    return new SearxngProvider(searxngEndpoint, env.BJS_SEARXNG_ENGINES?.trim() || undefined);
  }
  rejectBrowserSearchInMcp(env, forced);
  if (
    forced === "openserp" ||
    (!forced &&
      !isMcpStdio(env) &&
      configured(env, "BJS_OPENSERP_ENDPOINT") &&
      (await OpenSerpProvider.isAvailable(openSerpEndpoint)))
  ) {
    log.info(`search provider: openserp (${engine}) via ${openSerpEndpoint}`);
    return new OpenSerpProvider(openSerpEndpoint, engine);
  }
  if (
    forced === "chrome" ||
    (!forced && shouldAutoDetectChromeCdp(env) && (await ChromeProvider.isAvailable(endpoint)))
  ) {
    log.info(`search provider: chrome (${engine}) via ${endpoint}`);
    return new ChromeProvider(endpoint, engine);
  }
  if (forced === "serper" || (!forced && key)) {
    if (!key) throw new Error("BJS_SEARCH_PROVIDER=serper needs SERPER_API_KEY");
    log.info("search provider: serper");
    return new SerperProvider(key);
  }

  log.info(
    "search provider: brave -> duckduckgo scrape. For much better results set BRAVE_API_KEY or SERPER_API_KEY, " +
      "or point BJS_SEARXNG_ENDPOINT, BJS_OPENSERP_ENDPOINT or BJS_CDP_ENDPOINT at a local backend (docs/search-backends.md).",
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
