import { RateLimitedError, BlockedError, TransientError } from "../core/http.js";
import { log } from "../log.js";
import { sourceForUrl } from "../core/sources.js";
import type { RawHit } from "../core/types.js";
import { enrichAdp } from "./adp.js";
import { enrichAshby } from "./ashby.js";
import { enrichDayforce } from "./dayforce.js";
import { employerGreenhouseId, enrichGreenhouse } from "./greenhouse.js";
import { enrichLever } from "./lever.js";
import { enrichOracle } from "./oracle.js";
import { enrichPage, fallback } from "./page.js";
import { enrichSmartRecruiters } from "./smartrecruiters.js";
import type { EnrichedFields } from "./types.js";
import { enrichUltipro } from "./ultipro.js";
import { enrichWorkable } from "./workable.js";
import { enrichWorkday } from "./workday.js";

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
      slug === "greenhouse" || employerGreenhouseId(hit.url)
        ? await enrichGreenhouse(hit.url)
        : slug === "lever"
          ? await enrichLever(hit.url)
          : slug === "ashby"
            ? await enrichAshby(hit.url)
            : slug === "smartrecruiters"
              ? await enrichSmartRecruiters(hit.url)
              : slug === "oracle"
                ? await enrichOracle(hit.url)
                : slug === "ultipro"
                  ? await enrichUltipro(hit.url)
                  : slug === "workable"
                    ? await enrichWorkable(hit.url)
                    : slug === "dayforce"
                      ? await enrichDayforce(hit.url)
                      : slug === "adp"
                        ? await enrichAdp(hit.url)
                        : slug === "workday"
                          ? await enrichWorkday(hit.url)
                          : null;
    if (structured) return merge(hit, structured);

    const page = await enrichPage(hit);
    if (page) return merge(hit, page);
  } catch (error) {
    // A block is not an unreadable page. Swallowing it here made the two
    // indistinguishable downstream, so a rate-limited run reported "no job
    // posting could be read" for pages that read perfectly a minute earlier —
    // telling the caller to give up when the right answer was to wait.
    if (error instanceof RateLimitedError || error instanceof BlockedError || error instanceof TransientError)
      throw error;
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
