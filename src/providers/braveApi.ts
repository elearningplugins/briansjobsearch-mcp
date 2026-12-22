import { stripTags } from "../core/entities.js";
import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

/**
 * Brave's `freshness` is a rolling window, which is what this methodology
 * actually wants — unlike a calendar-day range, `pd` at 09:00 means the last
 * 24 hours, not "since midnight".
 */
export function freshnessFor(hours: number): string {
  if (hours <= 24) return "pd";
  if (hours <= 24 * 7) return "pw";
  if (hours <= 24 * 31) return "pm";
  return "py";
}

interface BraveWebResult {
  url?: string;
  title?: string;
  description?: string;
  page_age?: string;
}

/** Strips the <strong> tags Brave wraps around matched terms. */
function clean(value: string): string {
  return stripTags(value).replace(/\s+/g, " ").trim();
}

/**
 * The official Brave Search API.
 *
 * This is the backend that actually fits the methodology: `site:` operators
 * work natively, `freshness=pd` is a real rolling 24-hour window, and Brave
 * runs its own index rather than reselling Google — so it is not the traffic
 * Google is busy challenging. The free tier is 2,000 queries a month at one
 * query per second, and a full 40-source validation sweep is well under 400.
 *
 * Get a key at https://api-dashboard.search.brave.com and set BRAVE_API_KEY.
 */
export class BraveApiProvider implements SearchProvider {
  readonly name = "brave-api";
  // The free tier is one query per second; concurrency would only earn a 429.
  readonly concurrency = 1;
  readonly minIntervalMs = 1_100;

  constructor(
    private readonly apiKey: string,
    private readonly perQuery = 20,
  ) {}

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query.query);
    url.searchParams.set("count", String(Math.min(this.perQuery, 20)));
    url.searchParams.set("freshness", freshnessFor(query.freshnessHours));
    url.searchParams.set("result_filter", "web");
    url.searchParams.set("safesearch", "off");

    const response = await httpFetch(url.toString(), {
      headers: {
        accept: "application/json",
        "accept-encoding": "gzip",
        "x-subscription-token": this.apiKey,
      },
      timeoutMs: 20_000,
      retries: 1,
    });

    if (response.status === 429) throw new RateLimitedError("brave-api");
    if (response.status === 401 || response.status === 403) {
      throw new Error("Brave Search API rejected the key in BRAVE_API_KEY.");
    }
    if (!response.ok) {
      log.warn("brave-api non-ok", { status: response.status, source: query.source });
      return [];
    }

    const body = (await response.json()) as { web?: { results?: BraveWebResult[] } };
    const hits = (body.web?.results ?? [])
      .filter((result): result is BraveWebResult & { url: string } => Boolean(result.url))
      .map((result) => ({
        url: result.url,
        title: clean(result.title ?? ""),
        snippet: clean(result.description ?? ""),
        source: query.source,
        // page_age is Brave's crawl estimate — a hint, never authoritative.
        provider_date: result.page_age ?? null,
      }));

    log.debug("brave-api hits", { source: query.source, count: hits.length });
    return hits;
  }
}
