import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

/** BJS's own duckduckgo mapping: 24h -> d, then w / m / y. */
function dateFilter(hours: number): string {
  if (hours <= 24) return "d";
  if (hours <= 24 * 7) return "w";
  if (hours <= 24 * 31) return "m";
  return "y";
}

const RESULT_RE =
  /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;

function decode(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** DDG's html endpoint wraps outbound links in /l/?uddg=<encoded>. */
function unwrap(href: string): string {
  const raw = href.startsWith("//") ? `https:${href}` : href;
  try {
    const url = new URL(raw, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : url.toString();
  } catch {
    return raw;
  }
}

/**
 * Scrapes the DuckDuckGo html endpoint. No API key, so this is the default, but
 * it is also the component most likely to be throttled — it surfaces that as a
 * RateLimitedError rather than pretending it found nothing.
 */
export class DuckDuckGoProvider implements SearchProvider {
  readonly name = "duckduckgo";
  readonly concurrency = 1;
  readonly minIntervalMs = 1_500;

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const url =
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query.query)}` +
      `&df=${dateFilter(query.freshnessHours)}`;

    const response = await httpFetch(url, {
      headers: { accept: "text/html", "accept-language": "en-US,en;q=0.9" },
      timeoutMs: 20_000,
    });

    if (response.status === 202 || response.status === 403) throw new RateLimitedError(url);
    if (!response.ok) {
      log.warn("ddg non-ok", { status: response.status, source: query.source });
      return [];
    }

    const html = await response.text();
    if (/anomaly|challenge-form|unusual traffic/i.test(html)) throw new RateLimitedError(url);

    const hits: RawHit[] = [];
    for (const match of html.matchAll(RESULT_RE)) {
      const target = unwrap(match[1]);
      if (!/^https?:/i.test(target)) continue;
      hits.push({
        url: target,
        title: decode(match[2] ?? ""),
        snippet: decode(match[3] ?? ""),
        source: query.source,
        provider_date: null,
      });
    }
    log.debug("ddg hits", { source: query.source, count: hits.length });
    return hits;
  }
}
