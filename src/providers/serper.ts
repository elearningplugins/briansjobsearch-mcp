import { httpFetch, RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import type { SearchProvider } from "./types.js";

/** Serper passes Google's tbs value straight through. */
function tbs(hours: number): string {
  if (hours <= 1) return "qdr:h";
  if (hours <= 24) return "qdr:d";
  if (hours <= 24 * 7) return "qdr:w";
  if (hours <= 24 * 31) return "qdr:m";
  return "qdr:y";
}

interface SerperOrganic {
  link?: string;
  title?: string;
  snippet?: string;
  date?: string;
}

/** Google results via serper.dev. Used whenever SERPER_API_KEY is set. */
export class SerperProvider implements SearchProvider {
  readonly name = "serper";
  readonly concurrency = 5;

  constructor(private readonly apiKey: string) {}

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const response = await httpFetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "x-api-key": this.apiKey, "content-type": "application/json" },
      body: JSON.stringify({ q: query.query, tbs: tbs(query.freshnessHours), num: 20 }),
      timeoutMs: 20_000,
    });

    if (response.status === 429) throw new RateLimitedError("serper");
    if (!response.ok) {
      log.warn("serper non-ok", { status: response.status, source: query.source });
      return [];
    }

    const body = (await response.json()) as { organic?: SerperOrganic[] };
    return (body.organic ?? [])
      .filter((item): item is SerperOrganic & { link: string } => Boolean(item.link))
      .map((item) => ({
        url: item.link,
        title: item.title ?? "",
        snippet: item.snippet ?? "",
        source: query.source,
        // Serper's relative "3 hours ago" is a hint only; never authoritative.
        provider_date: item.date ?? null,
      }));
  }
}
