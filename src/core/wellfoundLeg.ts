/** Wellfound as an internal leg of a comprehensive search. */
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
  /** True keeps only remote postings, false only on-site; omit to keep both. */
  remote?: boolean;
  limit?: number;
  /** Browse pages to read. Omitted means the module's own cap of twelve. */
  max_pages?: number;
  /** Time discovery may spend starting pages. Omitted means no clock. */
  budget_ms?: number;
  /** Postings to verify, below WELLFOUND_LEG_URL_CAP. */
  verify_cap?: number;
}

/** The direct-search shape: two browse pages and a dozen postings. */
export const WELLFOUND_DIRECT = { max_pages: 2, budget_ms: 4_000, verify_cap: 12 } as const;

export interface WellfoundLegResult {
  jobs: Job[];
  warnings: string[];
  meta: {
    /** Browse pages whose request never completed, as against ones that answered. */
    unreachable: number;
    /** Browse pages the roles asked for, before any cap or budget. */
    planned: number;
    /** Browse pages actually attempted. */
    read: number;
    /** Why fewer were read than planned, or null when all were. */
    stopped: WellfoundDiscovery["stopped"];
    /** True when no browse page answered, so the platform went unsearched. */
    failed: boolean;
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

/** Discover Wellfound postings for these roles and verify them into jobs. */
export async function wellfoundLeg(
  input: WellfoundLegInput,
  deps: WellfoundLegDeps = {},
): Promise<WellfoundLegResult> {
  const started = Date.now();
  const discover = deps.discover ?? discoverWellfound;
  const verify = deps.verify ?? verifyJobs;
  const warnings: string[] = [];
  const empty = (
    pages: WellfoundDiscovery["pages"],
    rateLimited: boolean,
    found = 0,
    // Defaulted to the pages read, for the paths that never reached discovery.
    bounds: { planned?: number; stopped?: WellfoundDiscovery["stopped"] } = {},
  ): WellfoundLegResult => ({
    jobs: [],
    warnings,
    meta: {
      pages,
      unreachable: pages.filter((page) => page.status === 0).length,
      planned: bounds.planned ?? pages.length,
      read: pages.length,
      stopped: bounds.stopped ?? null,
      failed: pages.length > 0 && pages.every((page) => page.status === 0),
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
  const rateLimited = discovered.pages.some((page) => page.status === 429);
  // status 0 is a request that never completed — DNS, a socket hang-up, a timeout — which discoverWellfound records and carries on from.
  const unreachable = discovered.pages.filter((page) => page.status === 0).length;
  const allFailed = discovered.pages.length > 0 && unreachable === discovered.pages.length;
  if (rateLimited) {
    warnings.push(
      "Wellfound rate-limited the browse pages, so discovery stopped early. What it returned is partial, " +
        "not the whole of Wellfound — retry later rather than concluding there is nothing there.",
    );
  }
  if (discovered.stopped && discovered.pages.length < discovered.planned) {
    const why = {
      page_cap: "the per-call page cap",
      budget: "the discovery budget",
      rate_limit: "Wellfound rate-limiting the browse pages",
    }[discovered.stopped];
    warnings.push(
      `Read ${discovered.pages.length} of ${discovered.planned} Wellfound browse page(s) before ${why} stopped it. ` +
        "The roles behind the unread pages were not searched on Wellfound.",
    );
  }
  if (unreachable) {
    warnings.push(
      `${unreachable} of ${discovered.pages.length} Wellfound browse page(s) could not be reached at all. ` +
        (allFailed
          ? "Wellfound was not searched on this run — that is not the same as Wellfound having nothing."
          : "What came back is partial rather than the whole of Wellfound."),
    );
  }

  if (!discovered.urls.length) {
    return empty(discovered.pages, rateLimited, 0, { planned: discovered.planned, stopped: discovered.stopped });
  }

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
      // The browse page carries no timestamp, so every posting is read anyway and liveness costs nothing extra beyond what enrichment already did.
      require_live: true,
      // Not the caller's display limit: this leg feeds a stream that dedupes and ranks later, so truncating here would silently lose coverage.
      limit: urls.length,
      concurrency: WELLFOUND_VERIFY_CONCURRENCY,
    });
    warnings.push(...verified.warnings);
    // verify_jobs has no remote filter, so this leg applies the one every other leg applies rather than merging unfiltered jobs into the result.
    const kept = verified.jobs.filter((job) => {
      if (input.remote === false && job.remote) return false;
      if (input.remote === true && !job.remote) return false;
      return true;
    });
    const dropped = verified.jobs.length - kept.length;
    if (dropped > 0) {
      warnings.push(
        `Dropped ${dropped} Wellfound posting(s) that did not match remote: ${String(input.remote)}.`,
      );
    }
    return {
      jobs: kept,
      warnings,
      meta: {
        pages: discovered.pages,
        unreachable,
        planned: discovered.planned,
        read: discovered.pages.length,
        stopped: discovered.stopped,
        failed: allFailed,
        rate_limited: rateLimited,
        urls_found: discovered.urls.length,
        urls_verified: urls.length,
        jobs: kept.length,
        elapsed_ms: Date.now() - started,
      },
    };
  } catch (error) {
    warnings.push(
      `Wellfound postings were found but could not be verified: ${String(error)}. They are not closed; retry later.`,
    );
    return empty(discovered.pages, rateLimited, discovered.urls.length, { planned: discovered.planned, stopped: discovered.stopped });
  }
}
