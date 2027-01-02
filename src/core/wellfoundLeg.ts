/** Wellfound as an internal leg of a comprehensive search. */
import { discoverWellfound, type WellfoundDiscovery } from "./wellfound.js";
import { verifyJobs } from "./verifyJobs.js";
import { titleMatches } from "./expandBoards.js";
import { widenRoles, type RoleBreadth } from "./roleSynonyms.js";
import type { Job } from "./types.js";

/** Posting URLs one leg will verify. Matches discoverWellfound's own cap. */
export const WELLFOUND_LEG_URL_CAP = 100;

/** One at a time: every URL in this leg is the same host. */
export const WELLFOUND_VERIFY_CONCURRENCY = 1;

/** A page that did not deliver: no response at all, or an error status. */
function isUnreachable(page: { status: number }): boolean {
  // 429 is counted separately: the host answered, and it is retryable soon.
  return page.status === 0 || (page.status >= 400 && page.status !== 429);
}

function countUnreachable(pages: Array<{ status: number }>): number {
  return pages.filter(isUnreachable).length;
}

export interface WellfoundLegInput {
  roles: string[];
  location?: string;
  freshness_hours?: number;
  exclude?: string[];
  /** True keeps only remote postings, false only on-site; omit to keep both. */
  remote?: boolean;
  /** How widely titles match, as for every other source. Default broad. */
  role_breadth?: RoleBreadth;
  /** False matches the roles as given, in discovery and in the final title check alike. */
  widen_roles?: boolean;
  /** The titles the caller wrote, when `roles` arrives already widened. */
  asked_roles?: string[];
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
    /** Which stage failed, because "no browse page could be reached" is false when the pages read fine and verification was refused. */
    failure_reason: "browse-pages" | "verification" | null;
    /** Browse pages fetched, and how they answered. */
    pages: WellfoundDiscovery["pages"];
    /** True when a 429 cut discovery or verification short, so coverage is partial not empty. */
    rate_limited: boolean;
    /** Postings the host refused or failed to serve for a reason other than a 429. */
    refused: number;
    /** Network requests this leg actually issued, counted where they are sent — retries and redirect hops included. */
    requests: number;
    urls_found: number;
    urls_verified: number;
    /** Returned without a liveness check, because the host refused it; the leg is partial, not complete. */
    unverified_live: number;
    /** Which of the returned postings those were, so a later pass can disclose them without refetching. */
    unverified_urls: string[];
    jobs: number;
    elapsed_ms: number;
  };
}

export interface WellfoundLegDeps {
  discover?: typeof discoverWellfound;
  verify?: typeof verifyJobs;
}

/** Discover Wellfound postings for these roles and verify them into jobs. */
export async function wellfoundLeg(input: WellfoundLegInput, deps: WellfoundLegDeps = {}): Promise<WellfoundLegResult> {
  const started = Date.now();
  const discover = deps.discover ?? discoverWellfound;
  const verify = deps.verify ?? verifyJobs;
  const warnings: string[] = [];
  const empty = (
    pages: WellfoundDiscovery["pages"],
    rateLimited: boolean,
    found = 0,
    // Defaulted to the pages read, for the paths that never reached discovery.
    bounds: {
      planned?: number;
      stopped?: WellfoundDiscovery["stopped"];
      failed?: boolean;
      failure_reason?: WellfoundLegResult["meta"]["failure_reason"];
    } = {},
  ): WellfoundLegResult => ({
    jobs: [],
    warnings,
    meta: {
      pages,
      unreachable: countUnreachable(pages),
      planned: bounds.planned ?? pages.length,
      read: pages.length,
      stopped: bounds.stopped ?? null,
      // Stated by the caller wherever it knows, because a leg that never got as far as a page, or that read pages and then could not verify any of them, has no status-0 page to infer a failure from.
      failed: bounds.failed ?? (pages.length > 0 && pages.every((page) => isUnreachable(page))),
      failure_reason:
        bounds.failure_reason ??
        (pages.length > 0 && pages.every((page) => isUnreachable(page)) ? "browse-pages" : null),
      rate_limited: rateLimited,
      refused: 0,
      requests: pages.length,
      urls_found: found,
      urls_verified: 0,
      unverified_live: 0,
      unverified_urls: [],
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
      widen_roles: input.widen_roles,
      role_breadth: input.role_breadth,
      asked_roles: input.asked_roles,
      max_pages: input.max_pages,
      budget_ms: input.budget_ms,
    });
  } catch (error) {
    warnings.push(
      `The Wellfound role-page leg failed: ${String(error)}. Wellfound postings may be missing from this run; ` +
        "the other legs are unaffected.",
    );
    // Named, because a leg that never reached a browse page has no page to infer a stage from, and a null reason made the sweep report browse pages that could not be reached.
    return empty([], false, 0, { failed: true, failure_reason: "browse-pages" });
  }

  // A page that answered 429 is the host refusing, not a page with no jobs.
  const rateLimited = discovered.pages.some((page) => page.status === 429);
  // status 0 is a request that never completed — DNS, a socket hang-up, a timeout — which discoverWellfound records and carries on from.
  const unreachable = countUnreachable(discovered.pages);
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
  // Counted before discovery's own limit, so postings it cut are reported rather than lost.
  const matched = Math.max(discovered.matched ?? 0, discovered.urls.length);
  if (matched > urls.length) {
    warnings.push(
      `Wellfound discovery found ${matched} postings and this run verified the first ${urls.length}. ` +
        "Call verify_jobs on the rest to see the remainder.",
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
    // A rate limit during verification resolves rather than throwing, so without this a run whose every posting was refused reported completion.
    const blocked = verified.meta.blocked;
    // Against what was submitted, not what survived: freshness and exclusions also empty `jobs`, and calling that a failure reported an outage the host never had.
    const missed = blocked + (verified.meta.unread ?? 0);
    const allBlocked = missed > 0 && missed >= urls.length;
    const refused = new Set(verified.meta.unverified_urls);
    // A browse page's link names only a rough role, so each verified title meets the same title rule as every other source.
    const titles = input.widen_roles === false ? input.roles : widenRoles(input.roles, input.role_breadth ?? "broad");
    const titled = verified.jobs.filter((job) => titleMatches(job.title, titles));
    if (titled.length < verified.jobs.length) {
      warnings.push(
        `Left out ${verified.jobs.length - titled.length} Wellfound posting(s) whose verified title does not match the roles asked for.`,
      );
    }
    // verify_jobs has no remote filter, so this leg applies the one every other leg applies rather than merging unfiltered jobs into the result.
    const kept = titled.filter((job) => {
      if (input.remote === false && job.remote) return false;
      if (input.remote === true && !job.remote) return false;
      return true;
    });
    // Counted after the remote filter, because a refused posting this leg then drops is not a posting the caller has to distrust.
    const unverifiedCount = kept.filter((job) => refused.has(job.apply_url)).length;
    const dropped = titled.length - kept.length;
    if (dropped > 0) {
      warnings.push(`Dropped ${dropped} Wellfound posting(s) that did not match remote: ${String(input.remote)}.`);
    }
    return {
      jobs: kept,
      warnings,
      meta: {
        pages: discovered.pages,
        unreachable,
        // Blocked verification is the host refusing, which is retryable and is not the same as Wellfound having nothing.
        failed: allBlocked,
        // Named, because the browse pages read fine here and reporting them unreachable sent the caller after the wrong problem.
        failure_reason: allBlocked ? "verification" : null,
        // Only a 429, because a 403 or a 503 on a posting page did not rate-limit anything.
        // Liveness counts too: a 429 there is the host throttling this leg, and folding it into an untyped refusal reported unverified postings with rate_limited false.
        rate_limited:
          rateLimited || verified.meta.blocked_rate_limited > 0 || verified.meta.unverified_rate_limited > 0,
        refused: blocked - verified.meta.blocked_rate_limited,
        requests: discovered.pages.length + verified.meta.requests,
        planned: discovered.planned,
        read: discovered.pages.length,
        stopped: discovered.stopped,
        urls_found: matched,
        urls_verified: urls.length,
        unverified_live: unverifiedCount,
        unverified_urls: kept.filter((job) => refused.has(job.apply_url)).map((job) => job.apply_url),
        jobs: kept.length,
        elapsed_ms: Date.now() - started,
      },
    };
  } catch (error) {
    warnings.push(
      `Wellfound postings were found but could not be verified: ${String(error)}. They are not closed; retry later.`,
    );
    return empty(discovered.pages, rateLimited, discovered.urls.length, {
      planned: discovered.planned,
      stopped: discovered.stopped,
      failed: true,
      // The browse pages read fine; it was verification that threw, and reporting the pages unreachable sent the caller after the wrong problem.
      failure_reason: "verification",
    });
  }
}
