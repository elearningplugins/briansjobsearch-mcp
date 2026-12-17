import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

export const DEFAULT_SEARXNG_ENDPOINT = "http://127.0.0.1:8080";

/**
 * SearXNG's time_range is documented as day / month / year. There is no week,
 * so a 72-hour window has to widen to a month rather than silently narrow to a
 * day — losing real postings is worse than a little noise, since the
 * authoritative ATS timestamps filter properly afterwards.
 */
export function timeRangeFor(hours: number): string | null {
  if (hours <= 24) return "day";
  if (hours <= 24 * 31) return "month";
  if (hours <= 24 * 366) return "year";
  return null;
}

interface SearxngResult {
  url?: string;
  title?: string;
  content?: string;
  publishedDate?: string | null;
}

/**
 * A self-hosted [SearXNG](https://docs.searxng.org) metasearch instance.
 *
 * Worth having because it satisfies the one constraint that matters here: it
 * takes a real `time_range` recency filter, so freshness comes from the search
 * rather than from anything this server has to store. It also fans one query
 * out across many engines at once, which spreads the load that gets a
 * single-engine scraper blocked.
 *
 * It is still a metasearch proxy querying Google and friends from your address,
 * so it can inherit their rate limits — but it degrades to the engines that
 * still answer instead of failing outright.
 *
 * Run one with:
 *   docker run --rm -p 8080:8080 -v ./searxng:/etc/searxng searxng/searxng
 *
 * JSON output is off by default. In `settings.yml`, under `search:`, add `json`
 * to `formats:` beneath `html` — without it every request comes back 403.
 */
export class SearxngProvider implements SearchProvider {
  readonly name: string;
  // A local instance fanning out to many engines tolerates more than a scraper,
  // but it is still making real upstream requests on your behalf.
  readonly concurrency = 2;
  readonly minIntervalMs = 750;

  constructor(
    private readonly endpoint = DEFAULT_SEARXNG_ENDPOINT,
    /** Optional engine subset, e.g. "google,brave,duckduckgo". */
    private readonly engines?: string,
  ) {
    this.name = engines ? `searxng:${engines}` : "searxng";
  }

  static async isAvailable(endpoint = DEFAULT_SEARXNG_ENDPOINT): Promise<boolean> {
    try {
      const response = await fetch(new URL("/healthz", endpoint), {
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const url = new URL("/search", this.endpoint);
    url.searchParams.set("q", query.query);
    url.searchParams.set("format", "json");
    url.searchParams.set("language", "en");
    url.searchParams.set("safesearch", "0");
    if (this.engines) url.searchParams.set("engines", this.engines);

    const range = timeRangeFor(query.freshnessHours);
    if (range) url.searchParams.set("time_range", range);

    const response = await httpFetch(url.toString(), {
      headers: { accept: "application/json" },
      timeoutMs: 30_000,
      retries: 1,
      // The operator's own SearXNG, usually on localhost, is the one destination allowed to be private.
      publicOnly: false,
    });

    if (response.status === 403) {
      throw new Error(
        "SearXNG returned 403. JSON output is disabled by default: in settings.yml, " +
          "under `search:`, add `- json` to `formats:` below `- html`, then restart it.",
      );
    }
    if (response.status === 429) throw new RateLimitedError(url.toString());
    if (!response.ok) {
      log.warn("searxng non-ok", { status: response.status, source: query.source });
      return [];
    }

    const body = (await response.json()) as { results?: SearxngResult[] };
    const hits = (body.results ?? [])
      .filter((result): result is SearxngResult & { url: string } => Boolean(result.url))
      .map((result) => ({
        url: result.url,
        title: result.title ?? "",
        snippet: result.content ?? "",
        source: query.source,
        // Engine-reported dates are inconsistent across SearXNG's backends.
        provider_date: result.publishedDate ?? null,
      }));

    log.debug("searxng hits", { source: query.source, count: hits.length });
    return hits;
  }
}
