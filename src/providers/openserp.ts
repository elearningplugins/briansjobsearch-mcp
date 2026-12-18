import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

export const DEFAULT_OPENSERP_ENDPOINT = "http://127.0.0.1:7000";

interface OpenSerpResult {
  url?: string;
  title?: string;
  snippet?: string;
  type?: string;
}

/**
 * OpenSERP's `date` filter is a calendar-day range (`YYYYMMDD..YYYYMMDD`), not a
 * rolling window, so it can only approximate `freshness_hours`. That is fine
 * here: it is a coarse pre-filter, and the authoritative ATS timestamps applied
 * later are what actually decide freshness. Erring wide costs a little noise;
 * erring narrow would silently lose real postings.
 */
export function dateRange(hours: number, now = new Date()): string {
  const days = Math.max(1, Math.ceil(hours / 24));
  const stamp = (date: Date) =>
    `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(
      2,
      "0",
    )}`;
  const from = new Date(now.getTime() - days * 86_400_000);
  return `${stamp(from)}..${stamp(now)}`;
}

/**
 * Discovery through a self-hosted [OpenSERP](https://github.com/karust/openserp)
 * instance.
 *
 * This is the best of the backends. OpenSERP drives its own headless browser
 * inside its own process, so it gets a real Google SERP without borrowing the
 * user's browser window, needs no API key, and returns up to 100 organic
 * results per query — several times what a single rendered SERP page yields,
 * which is exactly what recall against a 40-source sweep needs.
 *
 * Run one with:
 *   docker run --rm -p 127.0.0.1:7000:7000 karust/openserp:latest serve
 * or `go install github.com/karust/openserp@latest && openserp serve`.
 */
export class OpenSerpProvider implements SearchProvider {
  readonly name: string;
  // A local service with its own browser pool tolerates more than a scraper.
  readonly concurrency = 2;
  readonly minIntervalMs = 250;

  constructor(
    private readonly endpoint = DEFAULT_OPENSERP_ENDPOINT,
    private readonly engine = "google",
    private readonly limit = 50,
  ) {
    this.name = `openserp:${engine}`;
  }

  /** True when an OpenSERP instance is actually listening. */
  static async isAvailable(endpoint = DEFAULT_OPENSERP_ENDPOINT): Promise<boolean> {
    try {
      const response = await fetch(new URL("/mega/engines", endpoint), {
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const url = new URL(`/${this.engine}/search`, this.endpoint);
    url.searchParams.set("text", query.query);
    url.searchParams.set("limit", String(this.limit));
    url.searchParams.set("date", dateRange(query.freshnessHours));
    url.searchParams.set("format", "json");
    url.searchParams.set("lang", "EN");

    const response = await httpFetch(url.toString(), {
      timeoutMs: 60_000,
      retries: 1,
      // The operator's own OpenSERP, usually on localhost, is the one destination allowed to be private.
      publicOnly: false,
    });

    if (response.status === 429) throw new RateLimitedError(url.toString());
    if (!response.ok) {
      log.warn("openserp non-ok", { status: response.status, source: query.source });
      return [];
    }

    const body = (await response.json()) as OpenSerpResult[] | { results?: OpenSerpResult[] };
    // The dedicated engine endpoints return a bare array; mega returns an object.
    const results = Array.isArray(body) ? body : (body.results ?? []);

    const hits = results
      .filter((result) => result.url && (result.type ?? "organic") === "organic")
      .map((result) => ({
        url: result.url!,
        title: result.title ?? "",
        snippet: result.snippet ?? "",
        source: query.source,
        provider_date: null,
      }));

    log.debug("openserp hits", { engine: this.engine, source: query.source, count: hits.length });
    return hits;
  }
}
