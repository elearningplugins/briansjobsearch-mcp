/**
 * Wellfound as an internal leg of a comprehensive search.
 *
 * Wellfound was already in DEFAULT_SOURCES, so every plan emitted a
 * `site:wellfound.com` query — and that was the whole of it. discoverWellfound
 * existed because ordinary web search missed a live posting fourteen hours old,
 * but nothing called it unless a caller knew to call discover_wellfound by
 * hand. So the route that exists precisely because search misses Wellfound
 * postings only ran when someone already suspected search had missed one.
 *
 * This runs it as a normal leg, additive to the web query rather than in place
 * of it, and turns its URLs into jobs through the same verification the rest of
 * the pipeline uses.
 *
 * What must not be lost in the wiring, all of it load-bearing:
 *
 *   - browse pages stay sequential with a 1.2s gap, and stop on the first 429;
 *   - a posting that could not be read because the host refused is retryable,
 *     never reported closed;
 *   - freshness is decided after the individual posting is fetched, because the
 *     browse page publishes no timestamp at all;
 *   - verification runs one at a time. Six-way is right for a mixed URL list
 *     and wrong here, where all hundred URLs are one host — the host that
 *     starts refusing everything after about ninety requests.
 */
import { discoverWellfound, type WellfoundDiscovery } from "./wellfound.js";
import { verifyJobs } from "./verifyJobs.js";
import type { Job } from "./types.js";

/** Posting URLs one leg will verify. Matches discoverWellfound's own cap. */
export const WELLFOUND_LEG_URL_CAP = 100;

/** One at a time: every URL in this leg is the same host. */
export const WELLFOUND_VERIFY_CONCURRENCY = 1;

export interface WellfoundLegInput {
  roles: string[];
  location?: string;
  freshness_hours?: number;
  exclude?: string[];
  limit?: number;
  /** Browse pages to read. Omitted means the module's own cap of twelve. */
  max_pages?: number;
  /** Time discovery may spend starting pages. Omitted means no clock. */
  budget_ms?: number;
  /**
   * Postings to verify, below WELLFOUND_LEG_URL_CAP.
   *
   * Verification is one request per posting and one at a time, so a hundred
   * postings is minutes. A sweep can afford that; a direct search cannot, and
   * a lower cap here is coverage traded for a result inside the deadline —
   * which is the trade the caller is already making by not running a sweep.
   */
  verify_cap?: number;
}

/**
 * The direct-search shape: two browse pages and a dozen postings.
 *
 * find_jobs answers inside a host's request deadline. The full leg — twelve
 * pages at a 1.2-second gap, then up to a hundred postings read one at a time —
 * is minutes, and a leg that overruns the deadline returns nothing at all. The
 * sweep runs the whole thing; this is the part that fits.
 */
export const WELLFOUND_DIRECT = { max_pages: 2, budget_ms: 4_000, verify_cap: 12 } as const;

export interface WellfoundLegResult {
  jobs: Job[];
  warnings: string[];
  meta: {
    /** Browse pages fetched, and how they answered. */
    pages: WellfoundDiscovery["pages"];
    /** True when a 429 cut discovery short, so coverage is partial not empty. */
    rate_limited: boolean;
    urls_found: number;
    urls_verified: number;
    jobs: number;
    elapsed_ms: number;
  };
}

export interface WellfoundLegDeps {
  discover?: typeof discoverWellfound;
  verify?: typeof verifyJobs;
}

/**
 * Discover Wellfound postings for these roles and verify them into jobs.
 *
 * Never throws: a leg that fails must not fail the run around it, so a failure
 * comes back as a warning and an empty job list.
 */
export async function wellfoundLeg(
  input: WellfoundLegInput,
  deps: WellfoundLegDeps = {},
): Promise<WellfoundLegResult> {
  const started = Date.now();
  const discover = deps.discover ?? discoverWellfound;
  const verify = deps.verify ?? verifyJobs;
  const warnings: string[] = [];
  const empty = (pages: WellfoundDiscovery["pages"], rateLimited: boolean, found = 0): WellfoundLegResult => ({
    jobs: [],
    warnings,
    meta: {
      pages,
      rate_limited: rateLimited,
      urls_found: found,
      urls_verified: 0,
      jobs: 0,
      elapsed_ms: Date.now() - started,
    },
  });

  let discovered: WellfoundDiscovery;
  try {
    discovered = await discover({
      roles: input.roles,
      location: input.location,
      limit: input.limit ?? WELLFOUND_LEG_URL_CAP,
      max_pages: input.max_pages,
      budget_ms: input.budget_ms,
    });
  } catch (error) {
    warnings.push(
      `The Wellfound role-page leg failed: ${String(error)}. Wellfound postings may be missing from this run; ` +
        "the other legs are unaffected.",
    );
    return empty([], false);
  }

  // A page that answered 429 is the host refusing, not a page with no jobs.
  // Saying which matters: the first reads as "Wellfound has nothing for this
  // role", and it is the reason to try again later.
  const rateLimited = discovered.pages.some((page) => page.status === 429);
  if (rateLimited) {
    warnings.push(
      "Wellfound rate-limited the browse pages, so discovery stopped early. What it returned is partial, " +
        "not the whole of Wellfound — retry later rather than concluding there is nothing there.",
    );
  }

  if (!discovered.urls.length) return empty(discovered.pages, rateLimited);

  const cap = Math.max(1, Math.min(input.verify_cap ?? WELLFOUND_LEG_URL_CAP, WELLFOUND_LEG_URL_CAP));
  const urls = discovered.urls.slice(0, cap);
  if (discovered.urls.length > urls.length) {
    warnings.push(
      `Wellfound discovery found ${discovered.urls.length} postings and this run verified the first ${urls.length}. ` +
        "Run a full sweep, or call verify_jobs on the rest, to see the remainder.",
    );
  }
  try {
    const verified = await verify({
      urls,
      freshness_hours: input.freshness_hours,
      exclude: input.exclude,
      // The browse page carries no timestamp, so every posting is read anyway
      // and liveness costs nothing extra beyond what enrichment already did.
      require_live: true,
      // Not the caller's display limit: this leg feeds a stream that dedupes
      // and ranks later, so truncating here would silently lose coverage.
      limit: urls.length,
      concurrency: WELLFOUND_VERIFY_CONCURRENCY,
    });
    warnings.push(...verified.warnings);
    return {
      jobs: verified.jobs,
      warnings,
      meta: {
        pages: discovered.pages,
        rate_limited: rateLimited,
        urls_found: discovered.urls.length,
        urls_verified: urls.length,
        jobs: verified.jobs.length,
        elapsed_ms: Date.now() - started,
      },
    };
  } catch (error) {
    warnings.push(
      `Wellfound postings were found but could not be verified: ${String(error)}. They are not closed; retry later.`,
    );
    return empty(discovered.pages, rateLimited, discovered.urls.length);
  }
}
