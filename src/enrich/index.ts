import { log } from "../log.js";
import { sourceForUrl } from "../core/sources.js";
import type { RawHit } from "../core/types.js";
import { enrichAshby } from "./ashby.js";
import { enrichGreenhouse } from "./greenhouse.js";
import { enrichLever } from "./lever.js";
import { enrichPage, fallback } from "./page.js";
import type { EnrichedFields } from "./types.js";

export type { EnrichedFields } from "./types.js";
export { looksClosed, parseJobPostingJsonLd, companyFromHost } from "./page.js";

/**
 * Prefer the ATS's own structured data, which gives a trustworthy posted
 * timestamp and a clean title, and fall back to parsing the page. Never throws:
 * a hit we cannot enrich still comes back with what the search told us.
 */
export async function enrich(hit: RawHit): Promise<EnrichedFields> {
  const slug = sourceForUrl(hit.url);
  try {
    const structured =
      slug === "greenhouse" ? await enrichGreenhouse(hit.url)
      : slug === "lever" ? await enrichLever(hit.url)
      : slug === "ashby" ? await enrichAshby(hit.url)
      : null;
    if (structured) return merge(hit, structured);

    const page = await enrichPage(hit);
    if (page) return merge(hit, page);
  } catch (error) {
    log.debug("enrich failed", { url: hit.url, error: String(error) });
  }
  return fallback(hit);
}

/** The enricher wins on every field it actually filled in. */
function merge(hit: RawHit, fields: EnrichedFields): EnrichedFields {
  const base = fallback(hit);
  return {
    ...base,
    ...fields,
    title: fields.title || base.title,
    company: fields.company || base.company,
    snippet: fields.snippet || base.snippet,
    apply_url: fields.apply_url || base.apply_url,
  };
}
