import { httpFetch, mapLimit, RateLimitedError, TransientError, BlockedError } from "./http.js";
import { looksClosed } from "../enrich/page.js";
import { log } from "../log.js";
import type { Job } from "./types.js";
import { POSTING_ID_PARAMS, postingIdOf } from "./normalize.js";

export interface LivenessVerdict {
  live: boolean;
  reason?: string;
  /** True when the host refused the check, so the verdict is indeterminate rather than evidence. */
  blocked?: boolean;
  /** True when that refusal was a 429 specifically, so a caller can report rate limiting rather than a plain refusal. */
  rateLimited?: boolean;
  /** Where the URL actually landed, after redirects. */
  finalUrl?: string;
}

/** Redirected to a board root or a search page: the posting itself is gone. */
function redirectedAway(from: string, to: string): boolean {
  try {
    const a = new URL(from);
    const b = new URL(to);
    if (a.pathname === b.pathname) return false;
    const depth = b.pathname.split("/").filter(Boolean).length;
    return depth <= 1 || /\/(search|jobs|careers|expired|closed)\/?$/i.test(b.pathname);
  } catch {
    return false;
  }
}

/** The posting id a redirect dropped: named by an identity parameter on the way in and found nowhere in the URL it landed on. */
function lostPostingId(from: string, to: string): string | null {
  try {
    const before = new URL(from);
    const named = [...before.searchParams].some(([key]) => POSTING_ID_PARAMS.includes(key.toLowerCase()));
    if (!named) return null;
    const id = postingIdOf(from);
    if (!id) return null;
    return postingIdOf(to) === id || to.toLowerCase().includes(id) ? null : id;
  } catch {
    return null;
  }
}

/** True when a page still shows the posting: its id, or its title, appears in the text. */
function showsPosting(text: string, id: string, title?: string): boolean {
  const flat = text.replace(/\s+/g, " ").toLowerCase();
  if (flat.includes(id.toLowerCase())) return true;
  const wanted = title?.replace(/\s+/g, " ").trim().toLowerCase();
  return Boolean(wanted && wanted.length >= 4 && flat.includes(wanted));
}

/**
 * Confirms a posting is still open. A returned job that 404s is worse than a
 * job we never returned, so anything we cannot confirm is dropped.
 */
export async function checkLiveness(url: string, title?: string): Promise<LivenessVerdict> {
  try {
    const response = await httpFetch(url, {
      headers: { accept: "text/html" },
      timeoutMs: 12_000,
      retries: 1,
      publicOnly: true,
    });

    if (response.status === 404 || response.status === 410) {
      return { live: false, reason: `http ${response.status}` };
    }
    if (response.status === 403 || response.status === 429) {
      // Blocked from checking, not evidence the posting is gone.
      return {
        live: true,
        blocked: true,
        rateLimited: response.status === 429,
        reason: `unverified (http ${response.status})`,
      };
    }
    if (!response.ok) return { live: false, reason: `http ${response.status}` };

    const finalUrl = response.url || url;
    if (redirectedAway(url, finalUrl)) {
      return { live: false, reason: `redirected to ${finalUrl}` };
    }

    const body = (await response.text()).slice(0, 60_000);
    // A careers page reached from ?gh_jid=123 that no longer names the posting is a listing, not the job, even though the path did not change.
    const lost = lostPostingId(url, finalUrl);
    if (lost && !showsPosting(body.replace(/<[^>]+>/g, " "), lost, title)) {
      return { live: false, reason: `redirected to ${finalUrl}, which no longer shows posting ${lost}` };
    }
    if (looksClosed(body.replace(/<[^>]+>/g, " "))) {
      return { live: false, reason: "page says the posting is closed" };
    }
    return { live: true, finalUrl };
  } catch (error) {
    log.debug("liveness check failed", { url, error: String(error) });
    // A refusal or a server outage that outlived its retries says nothing about the posting, and dropping it for either called a host's bad day a dead link.
    if (error instanceof RateLimitedError) {
      return { live: true, blocked: true, rateLimited: true, reason: "unverified (rate limited)" };
    }
    if (error instanceof BlockedError) {
      return { live: true, blocked: true, reason: `unverified (http ${error.status})` };
    }
    if (error instanceof TransientError) {
      return { live: true, blocked: true, reason: `unverified (server error ${error.status})` };
    }
    return { live: false, reason: "unreachable" };
  }
}

export interface LivenessResult {
  live: Job[];
  dead: Array<{ job: Job; reason: string }>;
  /** How many verdicts the host refused, so a caller can tell a blocked batch from a dead one. */
  blocked: number;
  /** Which postings those were, so a caller that truncates its results can count only the ones it kept. */
  blockedUrls: string[];
  /** How many of the refusals were a 429, because collapsing those into an untyped block lost the one fact that says the host throttled us. */
  rateLimited: number;
}

/** Checks a batch with bounded concurrency. */
export async function filterLive(jobs: Job[], concurrency = 6): Promise<LivenessResult> {
  const verdicts = await mapLimit(jobs, concurrency, (job) => checkLiveness(job.apply_url, job.title));
  const live: Job[] = [];
  const dead: Array<{ job: Job; reason: string }> = [];

  let blocked = 0;
  let rateLimited = 0;
  const blockedUrls: string[] = [];

  jobs.forEach((job, index) => {
    const verdict = verdicts[index];
    if (verdict.blocked) {
      blocked++;
      if (verdict.rateLimited) rateLimited++;
      blockedUrls.push(job.apply_url);
    }
    if (verdict.live) live.push(job);
    else dead.push({ job, reason: verdict.reason ?? "unknown" });
  });

  return { live, dead, blocked, blockedUrls, rateLimited };
}
