import { enrich } from "../enrich/index.js";
import type { ClosedReason } from "../enrich/types.js";
import { log } from "../log.js";
import { dedupe } from "./dedupe.js";
import { filterFreshness } from "./freshness.js";
import { mapLimit, RateLimitedError } from "./http.js";
import { filterLive } from "./liveness.js";
import { jobId } from "./normalize.js";
import { assertPublicHttpUrl, UnsafeUrlError } from "./safeUrl.js";
import { sourceForUrl } from "./sources.js";
import { extractSalary } from "../enrich/salary.js";
import type { Job } from "./types.js";
import { classifyWorkplace } from "./location.js";

export const MAX_VERIFY_URLS = 100;

export interface VerifyJobsInput {
  /** Posting URLs to verify. Plain strings, or objects carrying a search hint. */
  urls: Array<string | { url: string; title?: string; snippet?: string }>;
  /** Window to filter on. Pass 0 to skip freshness filtering entirely. */
  freshness_hours?: number;
  /** Drop postings whose posted date could not be established. Default false. */
  drop_undated?: boolean;
  /**
   * Make an extra request per posting to confirm the link still resolves.
   * Default true.
   *
   * Postings the page itself declares closed — a 404, a "position filled"
   * notice, or an elapsed `validThrough` — are dropped either way. That costs
   * no request and is the employer's own statement, so this flag does not and
   * should not suppress it.
   */
  require_live?: boolean;
  exclude?: string[];
  limit?: number;
  /**
   * Postings read at once. Default 6.
   *
   * Six is right for a mixed list of URLs, where six requests land on six
   * different hosts. It is wrong for a list that came from one host: Wellfound
   * answers about ninety requests before it starts refusing everything,
   * including postings that read fine a minute earlier, so the leg that reads
   * its browse pages one at a time must not then verify their contents six at
   * a time. Pass 1 for a single-host list.
   */
  concurrency?: number;
}

export interface RejectedJob {
  url: string;
  reason: string;
}

export interface VerifyJobsResult {
  jobs: Job[];
  rejected: RejectedJob[];
  warnings: string[];
  meta: {
    submitted: number;
    after_dedupe: number;
    after_freshness: number;
    after_liveness: number;
    returned: number;
    elapsed_ms: number;
  };
}

function normalizeInput(
  entries: VerifyJobsInput["urls"],
): Array<{ url: string; title: string; snippet: string }> {
  const seen = new Set<string>();
  const out: Array<{ url: string; title: string; snippet: string }> = [];

  for (const entry of entries) {
    const raw = typeof entry === "string" ? { url: entry } : entry;
    const url = raw?.url?.trim();
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: raw.title ?? "", snippet: raw.snippet ?? "" });
  }
  return out;
}

function excluded(job: Job, terms: string[]): boolean {
  if (!terms.length) return false;
  const haystack = `${job.title} ${job.company} ${job.snippet}`.toLowerCase();
  return terms.some((term) => term.trim() && haystack.includes(term.toLowerCase().trim()));
}

/**
 * Turns a list of candidate posting URLs into verified job records — the second
 * half of the pipeline, without the search.
 *
 * This exists because the discovery half is better done by whoever already has
 * a working web search: a host AI running the plan_search queries never meets a
 * CAPTCHA. What it cannot do is read Greenhouse's `first_published` or confirm a
 * posting is still open. That is what this does, and the timestamps it reads
 * from the ATS are more trustworthy than any search engine's recency filter.
 */
/**
 * Says why a posting was dropped, rather than only that it was.
 *
 * These four verdicts deserve different amounts of trust. A 404 is conclusive.
 * An elapsed `validThrough` is the weakest of them: employers set an expiry
 * once and rarely revisit it, so a live posting can carry a date months past
 * while still accepting applications. Reporting all four as "the posting is
 * closed" left no way to tell a filled role from a stale field, which is
 * exactly the judgement a caller asking "why is this job missing?" needs.
 */
export function closedReason(reason: ClosedReason, detail?: string): string {
  const because = detail ? ` (${detail})` : "";
  switch (reason) {
    case "gone":
      return `the posting is gone${because}`;
    case "delisted":
      return `the platform no longer lists this posting${because}`;
    case "stated-filled":
      return `the posting says it is closed${because}`;
    case "expired":
      // Named as the employer's claim rather than as fact, because that is what
      // it is, and because an unmaintained expiry date is a common false
      // positive worth double-checking by hand.
      return `the employer's stated expiry has passed${because}`;
  }
}

export async function verifyJobs(input: VerifyJobsInput): Promise<VerifyJobsResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const rejected: RejectedJob[] = [];

  const freshnessHours = input.freshness_hours ?? 24;
  const requireLive = input.require_live ?? true;
  const limit = Math.max(1, input.limit ?? 25);

  const candidates = normalizeInput(input.urls);
  const safe: Array<{ url: string; title: string; snippet: string }> = [];
  for (const candidate of candidates) {
    try {
      await assertPublicHttpUrl(candidate.url);
      safe.push(candidate);
    } catch (error) {
      const reason = error instanceof UnsafeUrlError ? error.message : String(error);
      rejected.push({ url: candidate.url, reason });
    }
  }
  if (safe.length !== candidates.length) {
    warnings.push(`Rejected ${candidates.length - safe.length} URL(s) that failed outbound safety checks.`);
  }
  if (candidates.length !== input.urls.length) {
    warnings.push(
      `Ignored ${input.urls.length - candidates.length} entr(ies) that were duplicates or not http(s) URLs.`,
    );
  }
  if (!safe.length) {
    return empty(warnings.concat("No usable URLs were supplied."), rejected, 0, started);
  }

  const examined = safe.slice(0, MAX_VERIFY_URLS);
  if (safe.length > MAX_VERIFY_URLS) {
    warnings.push(`Verified the first ${MAX_VERIFY_URLS} of ${safe.length} URLs.`);
  }

  // --- enrichment ---------------------------------------------------------
  let blocked = 0;
  const concurrency = Math.max(1, Math.trunc(input.concurrency ?? 6));
  const enriched = await mapLimit(examined, concurrency, async (candidate) => {
    let fields;
    try {
      fields = await enrich({
      url: candidate.url,
      title: candidate.title,
      snippet: candidate.snippet,
        source: sourceForUrl(candidate.url),
      });
    } catch (error) {
      if (error instanceof RateLimitedError) {
        blocked++;
        return { job: null, closed: undefined, detail: undefined, url: candidate.url, blocked: true };
      }
      throw error;
    }
    const job: Job = {
      id: jobId(fields.apply_url),
      title: fields.title,
      company: fields.company,
      location: fields.location,
      remote: fields.remote ?? /remote/i.test(`${fields.location} ${fields.title} ${fields.snippet}`),
      workplace: classifyWorkplace(null, `${fields.location} ${fields.title}`),
      posted_at: fields.posted_at,
      freshness_confidence: fields.freshness_confidence,
      source: fields.source || sourceForUrl(fields.apply_url),
      apply_url: fields.apply_url,
      snippet: fields.snippet,
      // The enricher reads the whole page; the snippet is 400 characters and
      // almost never reaches the pay, which is usually stated at the foot.
      salary: fields.salary ?? extractSalary(fields.snippet) ?? null,
    };
    return { job, closed: fields.closed, detail: fields.closedDetail, url: candidate.url, blocked: false };
  });

  const open: Job[] = [];
  for (const entry of enriched) {
    if (entry.blocked || !entry.job) {
      rejected.push({ url: entry.url, reason: "the host rate-limited or blocked the request; try again later" });
    } else if (entry.closed) rejected.push({ url: entry.url, reason: closedReason(entry.closed, entry.detail) });
    else if (!entry.job.title) rejected.push({ url: entry.url, reason: "no job posting could be read from the page" });
    else open.push(entry.job);
  }

  if (blocked) {
    // Worth saying loudly: these postings are not gone, and a caller who reads
    // the rejections as "dead" will wrongly drop live jobs.
    warnings.push(
      `${blocked} posting(s) could not be read because the host rate-limited the request. ` +
        "They are not closed — slow down and retry rather than treating them as gone.",
    );
  }

  // --- dedupe / exclude ---------------------------------------------------
  const deduped = dedupe(open).filter((job) => {
    if (!excluded(job, input.exclude ?? [])) return true;
    rejected.push({ url: job.apply_url, reason: "matched an exclude term" });
    return false;
  });

  // --- freshness ----------------------------------------------------------
  let fresh = deduped;
  if (freshnessHours > 0) {
    const outcome = filterFreshness(deduped, freshnessHours);
    for (const stale of outcome.droppedStale) {
      rejected.push({ url: stale.apply_url, reason: `posted before the ${freshnessHours}h window` });
    }
    fresh = outcome.kept;

    if (input.drop_undated) {
      const undated = new Set(outcome.unknown.map((job) => job.apply_url));
      fresh = fresh.filter((job) => {
        if (!undated.has(job.apply_url)) return true;
        rejected.push({ url: job.apply_url, reason: "no trustworthy posted date" });
        return false;
      });
    } else if (outcome.unknown.length) {
      warnings.push(
        `${outcome.unknown.length} posting(s) carry no trustworthy timestamp; they are returned with ` +
          `posted_at: null and freshness_confidence: "low". Say the date is unknown rather than implying they are fresh.`,
      );
    }
  }

  // --- liveness -----------------------------------------------------------
  let live = fresh;
  if (requireLive) {
    const outcome = await filterLive(fresh);
    for (const dead of outcome.dead) {
      rejected.push({ url: dead.job.apply_url, reason: `not live: ${dead.reason}` });
    }
    live = outcome.live;
  } else {
    warnings.push("Liveness checking was disabled; these links have not been confirmed to still work.");
  }

  const jobs = live.slice(0, limit);
  log.info("verified postings", { submitted: examined.length, returned: jobs.length });

  return {
    jobs,
    rejected,
    warnings,
    meta: {
      submitted: examined.length,
      after_dedupe: deduped.length,
      after_freshness: fresh.length,
      after_liveness: live.length,
      returned: jobs.length,
      elapsed_ms: Date.now() - started,
    },
  };
}

function empty(
  warnings: string[],
  rejected: RejectedJob[],
  submitted: number,
  started: number,
): VerifyJobsResult {
  return {
    jobs: [],
    rejected,
    warnings,
    meta: {
      submitted,
      after_dedupe: 0,
      after_freshness: 0,
      after_liveness: 0,
      returned: 0,
      elapsed_ms: Date.now() - started,
    },
  };
}
