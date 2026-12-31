import { RateLimitedError, BlockedError, TransientError } from "../core/http.js";
import { log } from "../log.js";
import { isDayOnly } from "../core/isoDate.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { sourceForUrl } from "../core/sources.js";
import type { RawHit } from "../core/types.js";
import type { RawPosting } from "../core/expandBoards.js";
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
    // A link shaped like a Teamtailor posting may sit on the employer's own domain, where only the feed says how the job is worked.
    if (slug === "gem") {
      const fromGem = await enrichFromGem(hit);
      if (fromGem) return merge(hit, fromGem);
    }
    if (FEED_SLUGS.has(slug) || (slug === "web" && TEAMTAILOR_LINK.test(hit.url))) {
      const fromFeed = await enrichFromFeed(hit);
      if (fromFeed) return merge(hit, fromFeed);
    }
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

/** Platforms whose board feed verify_jobs reads, as expand_boards does, because their pages swap title and company, drop the place or miss the date. */
const FEED_SLUGS = new Set(["personio", "trakstar", "breezy", "teamtailor", "bamboohr", "paylocity"]);
/** Kept in step with TEAMTAILOR_PATH in the board reader, which is loaded only on use. */
const TEAMTAILOR_LINK = /^https?:\/\/[^/]+\/jobs\/\d+(?:-[^/?#]*)?\/?(?:[?#]|$)/i;

/** The posting as its board's feed states it, with the page asked only for a date or pay the feed leaves out; null when the feed does not list it. */
async function enrichFromFeed(hit: RawHit): Promise<EnrichedFields | null> {
  // Loaded on use: the board reader imports this module's neighbours, and a static import would make a cycle.
  const { postingFromBoard } = await import("../core/expandBoards.js");
  const posting = await postingFromBoard(hit.url).catch(() => null);
  if (!posting) return null;
  const page = posting.posted_at && posting.salary ? null : await enrichPage(hit).catch(() => null);
  return postingFields(hit, posting, page);
}

/** A Gem posting from its job board API, which dates it and says whether it is open; its page answers 200 with the board even for a closed posting. */
async function enrichFromGem(hit: RawHit): Promise<EnrichedFields | null> {
  const { gemPostingFromBoard } = await import("../core/expandBoards.js");
  const posting = await gemPostingFromBoard(hit.url);
  if (posting === "gone") {
    return { ...fallback(hit), closed: "gone", closedDetail: "Gem's job board API no longer has this posting" };
  }
  return posting ? postingFields(hit, posting, null) : null;
}

/** A board's own record of a posting as enriched fields, with the page asked only for what the record leaves out. */
function postingFields(hit: RawHit, posting: RawPosting, page: EnrichedFields | null): EnrichedFields {
  const dayOnly = Boolean(posting.dayResolutionOnly) || isDayOnly(posting.posted_at);
  const workplace = posting.workplace ?? classifyWorkplace(null, `${posting.location} ${posting.title}`);
  return {
    title: posting.title,
    company: posting.company,
    location: posting.location,
    posted_at: posting.posted_at ? posting.posted_at.slice(0, dayOnly ? 10 : undefined) : (page?.posted_at ?? null),
    freshness_confidence: posting.posted_at ? (dayOnly ? "medium" : "high") : (page?.freshness_confidence ?? "low"),
    apply_url: hit.url,
    snippet: posting.snippet || page?.snippet || "",
    source: sourceForUrl(hit.url),
    salary: posting.salary || page?.salary || null,
    workplace,
    remote: remoteForWorkplace(workplace, posting.remote ?? false),
    listed: true,
  };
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
