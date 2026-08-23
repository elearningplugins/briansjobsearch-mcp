import { log } from "../log.js";
import { BraveProvider } from "./brave.js";
import { DuckDuckGoProvider } from "./duckduckgo.js";
import { FallbackProvider } from "./fallback.js";
import { SerperProvider } from "./serper.js";
import type { SearchProvider } from "./types.js";

export type { SearchProvider } from "./types.js";
export { BraveProvider } from "./brave.js";
export { DuckDuckGoProvider } from "./duckduckgo.js";
export { FallbackProvider } from "./fallback.js";
export { SerperProvider } from "./serper.js";

/**
 * Serper (Google) whenever a key is present — it is the only option that holds
 * up at volume. Otherwise a key-free chain: Brave first, since it honours
 * `site:` operators and has a real recency filter, DuckDuckGo behind it.
 */
export function createProvider(env: NodeJS.ProcessEnv = process.env): SearchProvider {
  const key = env.SERPER_API_KEY?.trim();
  if (key) {
    log.info("search provider: serper");
    return new SerperProvider(key);
  }
  log.info("search provider: brave -> duckduckgo (set SERPER_API_KEY for higher reliability)");
  return new FallbackProvider([new BraveProvider(), new DuckDuckGoProvider()]);
}
