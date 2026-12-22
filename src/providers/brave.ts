import { htmlText } from "../core/entities.js";
import { onDomain } from "../core/onDomain.js";
import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

/** Brave's own recency filter: past day / week / month / year. */
function timeFilter(hours: number): string {
  if (hours <= 24) return "pd";
  if (hours <= 24 * 7) return "pw";
  if (hours <= 24 * 31) return "pm";
  return "py";
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const decodeEntities = htmlText;

/**
 * Parses a Brave results page. Brave ships hashed Svelte class names, so we
 * anchor only on the stable parts: the `data-pos` result boundary, the
 * `search-snippet-title` title element, and the `generic-snippet` body.
 */
/** Brave's own pages, never a posting whose link merely mentions Brave. */
function isBravePage(href: string): boolean {
  try {
    return onDomain(new URL(href).hostname, "search.brave.com");
  } catch {
    return true;
  }
}

export function parseBraveResults(html: string, source: string): RawHit[] {
  const blocks = html.split(/data-pos="\d+"/).slice(1);
  const hits: RawHit[] = [];

  for (const block of blocks) {
    const href = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/)?.[1];
    if (!href || isBravePage(href)) continue;

    const title =
      block.match(/search-snippet-title[^"]*"[^>]*title="([^"]*)"/)?.[1] ??
      block.match(/search-snippet-title[^>]*>([\s\S]{0,300}?)<\/div>/)?.[1] ??
      "";
    const snippet =
      block.match(/generic-snippet[\s\S]{0,400}?class="content[^"]*"[^>]*>([\s\S]{0,700}?)<\/div>/)?.[1] ?? "";

    hits.push({
      url: href,
      title: decodeEntities(title),
      snippet: decodeEntities(snippet),
      source,
      provider_date: null,
    });
  }
  return hits;
}

/**
 * Brave Search over its public HTML endpoint. No API key, it honours `site:`
 * operators, and its `tf` recency filter maps cleanly onto freshness_hours —
 * which makes it the most dependable of the key-free options.
 */
export class BraveProvider implements SearchProvider {
  readonly name = "brave";
  // Brave challenges parallel traffic within a second or two; keep it single file.
  readonly concurrency = 1;
  readonly minIntervalMs = 1_200;

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const url =
      `https://search.brave.com/search?q=${encodeURIComponent(query.query)}` +
      `&tf=${timeFilter(query.freshnessHours)}&source=web`;

    const response = await httpFetch(url, {
      headers: {
        "user-agent": BROWSER_UA,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
      },
      timeoutMs: 20_000,
    });

    if (response.status === 403 || response.status === 429) throw new RateLimitedError(url);
    if (!response.ok) {
      log.warn("brave non-ok", { status: response.status, source: query.source });
      return [];
    }

    const html = await response.text();
    if (/id="challenge|captcha-container|Are you a robot/i.test(html)) {
      throw new RateLimitedError(url);
    }

    const hits = parseBraveResults(html, query.source);
    log.debug("brave hits", { source: query.source, count: hits.length });
    return hits;
  }
}
