import { RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import { googleTimeParam } from "../core/searchPlan.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import { CdpClient, renderAndExtract } from "./cdp.js";
import { extractorFor } from "./serpExtractor.js";
import type { SearchProvider } from "./types.js";

export const DEFAULT_CDP_ENDPOINT = "http://127.0.0.1:9333";

interface ExtractResult {
  status: "ok" | "blocked" | "consent" | "error";
  message?: string;
  results?: Array<{ url: string; title: string; snippet: string }>;
}

/** Engine SERP URLs, using each engine's own recency filter. */
function serpUrl(engine: string, query: string, hours: number): string {
  const q = encodeURIComponent(query);
  switch (engine) {
    case "google":
      return `https://www.google.com/search?q=${q}&num=20${googleTimeParam(hours)}`;
    case "bing": {
      const code = hours <= 24 ? "ez1" : hours <= 24 * 7 ? "ez2" : "ez3";
      return `https://www.bing.com/search?q=${q}&filters=ex1%3a%22${code}%22`;
    }
    case "duckduckgo": {
      const df = hours <= 24 ? "d" : hours <= 24 * 7 ? "w" : hours <= 24 * 31 ? "m" : "y";
      return `https://duckduckgo.com/?q=${q}&df=${df}`;
    }
    case "brave": {
      const tf = hours <= 24 ? "pd" : hours <= 24 * 7 ? "pw" : hours <= 24 * 31 ? "pm" : "py";
      return `https://search.brave.com/search?q=${q}&tf=${tf}`;
    }
    default:
      throw new Error(`unsupported engine: ${engine}`);
  }
}

/**
 * Runs each search in a real local Chrome over the DevTools Protocol, rather
 * than scraping an engine's HTML endpoint over plain fetch.
 *
 * This is the reliable way to execute the methodology locally. A real browser
 * gets the real SERP — it runs the page's JavaScript, carries a normal profile,
 * and is not the obviously-automated traffic that HTML endpoints challenge on
 * sight. It also means Google is usable, and Google is what the BJS
 * methodology is actually tuned for.
 *
 * Point it at any Chrome started with `--remote-debugging-port`; the Brian's
 * Job Search extension repo ships `tests/skills/extension-dev-session/scripts/launch.sh`,
 * which brings up an isolated Chrome for Testing on port 9333.
 */
export class ChromeProvider implements SearchProvider {
  readonly name: string;
  // One tab at a time: a real browser searching like a person is the point.
  readonly concurrency = 1;
  readonly minIntervalMs: number;

  private client?: CdpClient;

  constructor(
    private readonly endpoint = DEFAULT_CDP_ENDPOINT,
    private readonly engine = "google",
    minIntervalMs = 2_000,
  ) {
    this.name = `chrome:${engine}`;
    this.minIntervalMs = minIntervalMs;
  }

  /** True when a debuggable Chrome is actually listening. */
  static async isAvailable(endpoint = DEFAULT_CDP_ENDPOINT): Promise<boolean> {
    try {
      const response = await fetch(new URL("/json/version", endpoint), {
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async connect(): Promise<CdpClient> {
    if (!this.client) this.client = await CdpClient.connect(this.endpoint);
    return this.client;
  }

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const client = await this.connect();
    const url = serpUrl(this.engine, query.query, query.freshnessHours);

    const page = await renderAndExtract(client, url, extractorFor(this.engine));
    const extracted = page.extracted as ExtractResult | undefined;

    if (!extracted) {
      log.warn("chrome provider got no extraction result", { source: query.source });
      return [];
    }
    if (extracted.status === "blocked") {
      throw new RateLimitedError(url);
    }
    if (extracted.status === "consent") {
      // A human needs to accept the consent screen once in this profile.
      throw new Error(extracted.message ?? "search engine consent screen");
    }
    if (extracted.status === "error") {
      log.warn("chrome provider could not read the SERP", {
        source: query.source,
        message: extracted.message,
      });
      return [];
    }

    const hits = (extracted.results ?? []).map((result) => ({
      url: result.url,
      title: result.title,
      snippet: result.snippet,
      source: query.source,
      provider_date: null,
    }));
    log.debug("chrome hits", { engine: this.engine, source: query.source, count: hits.length });
    return hits;
  }

  close() {
    this.client?.close();
    this.client = undefined;
  }
}
