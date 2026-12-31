import { enrich } from "../enrich/index.js";
import type { ClosedReason } from "../enrich/types.js";
import { log } from "../log.js";
import { dedupeExact, groupRequisitions } from "./dedupe.js";
import { currentDeadline } from "./deadline.js";
import { filterFreshness } from "./freshness.js";
import { isDayOnly } from "./isoDate.js";
import { mapLimit, withRequestCount, RateLimitedError, BlockedError, TransientError } from "./http.js";
import { filterLive, notPostingWarning } from "./liveness.js";
import { jobId } from "./normalize.js";
import { assertPublicHttpUrl, UnsafeUrlError } from "./safeUrl.js";
import { sourceForUrl } from "./sources.js";
import { extractSalary } from "../enrich/salary.js";
import type { Job } from "./types.js";
import { classifyWorkplace, remoteForWorkplace } from "./location.js";
import { boardFromUrl } from "./expandBoards.js";
import { nameIsToken } from "./boardIdentity.js";
import { catalogName } from "./catalog.js";

export const MAX_VERIFY_URLS = 100;

export interface VerifyJobsInput {
  /** Posting URLs to verify. Plain strings, or objects carrying a search hint. */
  urls: Array<string | { url: string; title?: string; snippet?: string }>;
  /** Window to filter on. Pass 0 to skip freshness filtering entirely. */
  freshness_hours?: number;
  /** Drop postings whose posted date could not be established. Default false. */
  drop_undated?: boolean;
  /** Make an extra request per posting to confirm the link still resolves. */
  require_live?: boolean;
  exclude?: string[];
  limit?: number;
  /** Postings read at once. */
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
    /** Postings the host refused rather than answered. */
    blocked: number;
    /** How many of those were a 429 specifically, so a caller does not report a 403 as rate limiting. */
    blocked_rate_limited: number;
    /** Network requests this call actually issued, counted where they are sent — retries and redirect hops included. */
    requests: number;
    /** Postings the caller's time limit left unread. */
    unread?: number;
    /** Returned but not liveness-checked, because the host refused the check. */
    unverified_live: number;
    /** How many of the refused liveness checks were a 429, so a caller can report rate limiting rather than a plain refusal. */
    unverified_rate_limited: number;
    /** Which of the returned postings those were, so a caller that filters further can recount them. */
    unverified_urls: string[];
    elapsed_ms: number;
  };
}

function normalizeInput(entries: VerifyJobsInput["urls"]): Array<{ url: string; title: string; snippet: string }> {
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

/** Turns a list of candidate posting URLs into verified job records — the second half of the pipeline, without the search. */
/** Says why a posting was dropped, rather than only that it was. */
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
      // Named as the employer's claim rather than as fact, because that is what it is, and because an unmaintained expiry date is a common false positive worth double-checking by hand.
      return `the employer's stated expiry has passed${because}`;
  }
}

const BOARD_PAGE = "a company's job board, not a posting: pass it to expand_boards to read its postings";

/** Path words that name a board's listing rather than a posting: "/jobs", "/careers", "/apply", Greenhouse's "/embed/job_board", a locale such as "/en". */
const LISTING_WORDS =
  /^(?:jobs?|careers?|apply|openings|positions|vacancies|list|embed|job[-_]board|search|[a-z]{2}(?:[-_][a-z]{2})?)$/i;

/** Whether a link is a whole board on a platform we read, rather than one posting on it: nothing in its path names a posting once the board's own name and listing words are set aside. */
export function isBoardPage(url: string): boolean {
  const board = boardFromUrl(url);
  if (!board) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // An embed id names one posting, wherever the page is; Greenhouse's embed names it as token=<id>.
  if (["gh_jid", "ashby_jid", "jobId", "jid", "digest"].some((key) => parsed.searchParams.has(key))) return false;
  if (/^\d+$/.test(parsed.searchParams.get("token") ?? "")) return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (board.source === "zoho")
    return !segments.some((segment) => /^\d{6,}$/.test(segment)) && !/ViewJob/i.test(parsed.pathname);
  // Workday postings sit under /job/ or /details/; anything else on a Workday site is the site.
  if (board.source === "workday") return !segments.some((segment) => /^(?:job|details)$/i.test(segment));
  const token = board.token.toLowerCase();
  return segments.every((segment) => {
    const word = decodeURIComponent(segment).toLowerCase();
    return word === token || LISTING_WORDS.test(word);
  });
}

export async function verifyJobs(input: VerifyJobsInput): Promise<VerifyJobsResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const rejected: RejectedJob[] = [];

  const freshnessHours = input.freshness_hours ?? 24;
  const requireLive = input.require_live ?? true;
  const limit = Math.max(1, input.limit ?? 25);

  const normalized = normalizeInput(input.urls);
  // Capped before any DNS lookup: the safety check below resolves each host, and 102 URLs cost 102 lookups for 100 that could be read.
  const candidates = normalized.slice(0, MAX_VERIFY_URLS);
  if (normalized.length > MAX_VERIFY_URLS) {
    warnings.push(`Verified the first ${MAX_VERIFY_URLS} of ${normalized.length} URLs.`);
  }
  const safe: Array<{ url: string; title: string; snippet: string }> = [];
  let unread = 0;
  let boardPages = 0;
  const outOfTime = () => currentDeadline()?.aborted === true;
  const leftUnread = (url: string) => {
    unread++;
    rejected.push({ url, reason: "not read before the time limit; run verify_jobs on it again" });
  };
  for (const candidate of candidates) {
    if (outOfTime()) {
      leftUnread(candidate.url);
      continue;
    }
    // A board's front page names the company, so read as a posting it came back as a "job" titled with the company's name.
    if (isBoardPage(candidate.url)) {
      rejected.push({ url: candidate.url, reason: BOARD_PAGE });
      boardPages++;
      continue;
    }
    try {
      await assertPublicHttpUrl(candidate.url);
      safe.push(candidate);
    } catch (error) {
      const reason = error instanceof UnsafeUrlError ? error.message : String(error);
      rejected.push({ url: candidate.url, reason });
    }
  }
  if (boardPages) {
    warnings.push(
      `${boardPages} URL(s) were company job boards rather than postings; pass them to expand_boards to read their postings.`,
    );
  }
  if (safe.length + unread + boardPages !== candidates.length) {
    warnings.push(
      `Rejected ${candidates.length - safe.length - unread - boardPages} URL(s) that failed outbound safety checks.`,
    );
  }
  if (normalized.length !== input.urls.length) {
    warnings.push(
      `Ignored ${input.urls.length - normalized.length} entr(ies) that were duplicates or not http(s) URLs.`,
    );
  }
  if (!safe.length && !unread) {
    return empty(warnings.concat("No usable URLs were supplied."), rejected, 0, started);
  }

  const examined = safe;

  // --- enrichment ---------------------------------------------------------
  let blocked = 0;
  let blockedRateLimited = 0;
  let requests = 0;
  let blockedLive = new Set<string>();
  let notPostings: Array<{ url: string; page: string }> = [];
  let livenessRateLimited = 0;
  // Postings whose platform record was read just now, which the liveness check takes as shown even when the page draws itself with script.
  const listedByPlatform = new Set<string>();
  const concurrency = Math.max(1, Math.trunc(input.concurrency ?? 6));
  const enrichment = await withRequestCount(() =>
    mapLimit(examined, concurrency, async (candidate) => {
      const notRead = {
        job: null,
        closed: undefined,
        detail: undefined,
        url: candidate.url,
        blocked: false,
        unread: true,
      };
      if (outOfTime()) return notRead;
      let fields;
      try {
        fields = await enrich({
          url: candidate.url,
          title: candidate.title,
          snippet: candidate.snippet,
          source: sourceForUrl(candidate.url),
        });
      } catch (error) {
        if (error instanceof RateLimitedError || error instanceof BlockedError || error instanceof TransientError) {
          blocked++;
          if (error instanceof RateLimitedError) blockedRateLimited++;
          return { job: null, closed: undefined, detail: undefined, url: candidate.url, blocked: true, unread: false };
        }
        throw error;
      }
      // A page cut off mid-read comes back as the link alone, which is not a posting anyone read.
      if (outOfTime()) return notRead;
      const workplace = fields.workplace ?? classifyWorkplace(null, `${fields.location} ${fields.title}`);
      const job: Job = {
        id: jobId(fields.apply_url),
        title: fields.title,
        company: fields.company,
        location: fields.location,
        remote: remoteForWorkplace(
          workplace,
          fields.remote ?? /remote/i.test(`${fields.location} ${fields.title} ${fields.snippet}`),
        ),
        workplace,
        posted_at: fields.posted_at,
        freshness_confidence: fields.freshness_confidence,
        source: fields.source || sourceForUrl(fields.apply_url),
        apply_url: fields.apply_url,
        snippet: fields.snippet,
        // The enricher reads the whole page; the snippet is 400 characters and almost never reaches the pay, which is usually stated at the foot.
        salary: fields.salary ?? (extractSalary(fields.snippet) || null),
      };
      job.company = knownEmployer(job.company, job.apply_url);
      if (fields.listed) listedByPlatform.add(job.apply_url);
      return {
        job,
        closed: fields.closed,
        detail: fields.closedDetail,
        url: candidate.url,
        blocked: false,
        unread: false,
      };
    }),
  );
  const enriched = enrichment.result;
  requests += enrichment.requests;

  const open: Job[] = [];
  for (const entry of enriched) {
    if (entry.unread) leftUnread(entry.url);
    else if (entry.blocked || !entry.job) {
      rejected.push({ url: entry.url, reason: "the host refused or failed the request; try again later" });
    } else if (entry.closed) rejected.push({ url: entry.url, reason: closedReason(entry.closed, entry.detail) });
    else if (!entry.job.title) rejected.push({ url: entry.url, reason: "no job posting could be read from the page" });
    else open.push(entry.job);
  }

  if (unread) {
    warnings.push(
      `${unread} posting(s) were not read before the time limit, so this result is incomplete. They are not closed; run verify_jobs on them to check.`,
    );
  }
  if (blocked) {
    // Worth saying loudly: these postings are not gone, and a caller who reads the rejections as "dead" will wrongly drop live jobs.
    warnings.push(
      `${blocked} posting(s) could not be read because the host refused or failed the request` +
        `${blockedRateLimited ? `, ${blockedRateLimited} of them rate-limited` : ""}. ` +
        "They are not closed — slow down and retry rather than treating them as gone.",
    );
  }

  // --- dedupe / exclude ---------------------------------------------------
  // Exact duplicates only: separate requisitions sharing a label stay apart until each has passed its own date and link checks.
  const deduped = dedupeExact(open).filter((job) => {
    if (!excluded(job, input.exclude ?? [])) return true;
    rejected.push({ url: job.apply_url, reason: "matched an exclude term" });
    return false;
  });

  // --- freshness ----------------------------------------------------------
  // Run with no age cutoff too: drop_undated and the future-date check are separate from the window, and skipping this whole pass ignored both.
  const outcome = filterFreshness(deduped, freshnessHours > 0 ? freshnessHours : Number.POSITIVE_INFINITY);
  for (const stale of outcome.droppedStale) {
    // A day whose whole span ended before the window opened is simply old; only a day the window still touches is too coarse to place.
    const dayEnded =
      isDayOnly(stale.posted_at) &&
      Date.parse(`${stale.posted_at}T00:00:00Z`) + 86_400_000 < Date.now() - freshnessHours * 3_600_000;
    const reason =
      isDayOnly(stale.posted_at) && !dayEnded
        ? `dated only to the day ${stale.posted_at}, which cannot show it is inside the ${freshnessHours}h window`
        : `posted ${isDayOnly(stale.posted_at) ? `on ${stale.posted_at}, ` : ""}before the ${freshnessHours}h window`;
    rejected.push({ url: stale.apply_url, reason });
  }
  let fresh = outcome.kept;

  if (input.drop_undated) {
    const undated = new Set(outcome.unknown.map((job) => job.apply_url));
    fresh = fresh.filter((job) => {
      if (!undated.has(job.apply_url)) return true;
      rejected.push({ url: job.apply_url, reason: "no trustworthy posted date" });
      return false;
    });
  }

  // --- liveness -----------------------------------------------------------
  let live = fresh;
  if (requireLive) {
    // The same concurrency enrichment used, because this refetches every posting against the same host and a burst here is the burst the caller asked us not to make.
    const checked = await withRequestCount(() => filterLive(fresh, concurrency, listedByPlatform));
    const outcome = checked.result;
    requests += checked.requests;
    blockedLive = new Set(outcome.blockedUrls);
    notPostings = outcome.notPostings ?? [];
    livenessRateLimited = outcome.rateLimited;
    for (const dead of outcome.dead) {
      rejected.push({ url: dead.job.apply_url, reason: `not live: ${dead.reason}` });
    }
    live = outcome.live;
  } else {
    warnings.push("Liveness checking was disabled; these links have not been confirmed to still work.");
  }

  // Grouped only now, and only rows with one link status, so a row never shows a link with another requisition's verification.
  const grouped = groupRequisitions(
    live.map((job): Job => ({
      ...job,
      link_status: !requireLive ? "unchecked" : blockedLive.has(job.apply_url) ? "unconfirmed" : "confirmed",
    })),
  );
  const jobs = grouped.slice(0, limit);
  // A cut nobody is told about reads as the whole answer.
  if (grouped.length > jobs.length) {
    warnings.push(
      `Returned ${jobs.length} of ${grouped.length} live posting(s), the limit of ${limit}; pass a higher limit (up to 100) to see the rest.`,
    );
  }
  // Counted against what is actually returned, alternates included, because the limit can cut away the very postings the host refused to confirm.
  const unverifiedUrls = jobs
    .flatMap((job) => [job.apply_url, ...(job.alternate_urls ?? [])])
    .filter((url) => blockedLive.has(url));
  const unverifiedLive = unverifiedUrls.length;
  if (unverifiedLive) {
    warnings.push(
      `${unverifiedLive} of the returned posting(s) could not be confirmed, because the host refused the check, time ran out, the page did not show the job, or the link redirected to a page that shows the title but not the posting: ` +
        `${unverifiedUrls.join(", ")}. They are not confirmed dead, but their links are unconfirmed; retry later if you need certainty.`,
    );
  }
  const returned = new Set(jobs.flatMap((job) => [job.apply_url, ...(job.alternate_urls ?? [])]));
  const shells = notPostings.filter(({ url }) => returned.has(url));
  if (shells.length) warnings.push(notPostingWarning(shells));
  // Counted on what is returned, since dead links and the limit can remove undated postings after the date check.
  const undatedReturned = input.drop_undated ? 0 : jobs.filter((job) => !job.posted_at).length;
  if (undatedReturned) {
    warnings.push(
      `${undatedReturned} returned posting(s) carry no trustworthy timestamp; they come with ` +
        `posted_at: null and freshness_confidence: "low". Say the date is unknown rather than implying they are fresh.`,
    );
  }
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
      blocked,
      blocked_rate_limited: blockedRateLimited,
      requests,
      ...(unread ? { unread } : {}),
      unverified_live: unverifiedLive,
      unverified_rate_limited: livenessRateLimited,
      unverified_urls: unverifiedUrls,
      elapsed_ms: Date.now() - started,
    },
  };
}

function empty(warnings: string[], rejected: RejectedJob[], submitted: number, started: number): VerifyJobsResult {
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
      blocked: 0,
      blocked_rate_limited: 0,
      requests: 0,
      unverified_live: 0,
      unverified_rate_limited: 0,
      unverified_urls: [],
      elapsed_ms: Date.now() - started,
    },
  };
}

/** The catalog's name for a posting's board when the platform gave none or only its board ID; never a name made up from the ID. */
export function knownEmployer(company: string, url: string): string {
  const board = boardFromUrl(url);
  if (!board || (company.trim() && !nameIsToken(company, board.token))) return company;
  return catalogName(board.source, board.token) || company;
}
