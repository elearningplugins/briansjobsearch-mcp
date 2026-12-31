import { httpFetch, isAbortError, mapLimit, RateLimitedError, TransientError, BlockedError } from "./http.js";
import {
  closedMarker,
  isGatePage,
  looksClosed,
  parseJobPostingJsonLd,
  plainWords,
  shellTitle,
  showsTitle,
  shownMarkup,
  shownText,
} from "../enrich/page.js";
import { readDayforcePage } from "../enrich/dayforce.js";
import { sourceForUrl } from "./sources.js";
import { closureForTitle } from "./listingClosure.js";
import { isUltiproPosting, readUltiproPage } from "./ultipro.js";
import { currentDeadline } from "./deadline.js";
import { log } from "../log.js";
import type { Job } from "./types.js";
import { postingIdentity } from "./normalize.js";
import { namesAnotherEmployer } from "./postingIdentity.js";

export interface LivenessVerdict {
  live: boolean;
  reason?: string;
  /** True when the host refused the check, so the verdict is indeterminate rather than evidence. */
  blocked?: boolean;
  /** True when that refusal was a 429 specifically, so a caller can report rate limiting rather than a plain refusal. */
  rateLimited?: boolean;
  /** Where the URL actually landed, after redirects. */
  finalUrl?: string;
  /** The site page's own title, such as "Contact Us - Steampunk", when the link led to one instead of a posting. */
  notPosting?: string;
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

/** What a redirect did to the posting id the original URL stated, in its path or a parameter: kept it, swapped it for another posting's id from the same issuer, or dropped it. */
function redirectedId(from: string, to: string): { id: string; outcome: "kept" | "switched" | "dropped" } | null {
  const before = postingIdentity(from);
  if (!before) return null;
  const { id } = before;
  if (from === to) return { id, outcome: "kept" };
  const after = postingIdentity(to);
  if (after && (after.namespace === before.namespace || (before.provider && after.provider === before.provider))) {
    // One platform's link to another tenant is another employer's job, even when the number matches.
    return { id, outcome: after.namespace === before.namespace && after.id === id ? "kept" : "switched" };
  }
  if (after?.id === id) return { id, outcome: "kept" };
  try {
    if (mentionsId(new URL(to).pathname, id)) return { id, outcome: "kept" };
  } catch {
    return null;
  }
  return { id, outcome: "dropped" };
}

/** True when the id appears as a whole token, so 7777777 is not found inside 177777771. */
function mentionsId(text: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i").test(text);
}

/** Whether the page shows the posting: its own markup, or the job's title where a reader would see it. An answered request alone proves only that a server is up. */
function showsPosting(html: string, urls: string[], title: string | undefined, listed: boolean): boolean {
  if (parseJobPostingJsonLd(html, urls, title)) return true;
  if (isGatePage(html, title)) return false;
  if (listed || !plainWords(title ?? "")) return true;
  if (showsTitle(html, title!)) return true;
  return urls.some((url) => sourceForUrl(url) === "dayforce" && readDayforcePage(html, url) !== null);
}

/** Confirms a posting is still open: a dead link is dropped, and a page that does not show the job leaves it unconfirmed. `listed` means the platform's own API returned the posting moments ago, which is the evidence a script-drawn page lacks. */
export async function checkLiveness(url: string, title?: string, listed = false): Promise<LivenessVerdict> {
  // Workday's posting pages answer a client without cookies with a redirect loop or a 429, so its own record, read moments ago and still accepting applications, is the check.
  if (listed && sourceForUrl(url) === "workday") return { live: true };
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
    // The number alone proves nothing here: another employer's page is another employer's job.
    if (namesAnotherEmployer(url, finalUrl)) {
      return { live: false, reason: `redirected to ${finalUrl}, another employer's page` };
    }
    const redirect = redirectedId(url, finalUrl);
    // A short destination that still states the posting's id is a canonical link, not a board root, unless its path says the posting ended.
    if (
      redirectedAway(url, finalUrl) &&
      (redirect?.outcome !== "kept" || /\/(expired|closed)\/?$/i.test(new URL(finalUrl).pathname))
    ) {
      return { live: false, reason: `redirected to ${finalUrl}` };
    }

    const html = await response.text();
    const body = html.slice(0, 60_000);
    // Landing on another posting's id is that posting, whatever title the page shares with this one.
    if (redirect?.outcome === "switched") {
      return { live: false, reason: `redirected to ${finalUrl}, a different posting than ${redirect.id}` };
    }
    // A page reached from a posting id that its URL no longer names is a listing; only the id itself on the page is evidence the job is still there.
    if (redirect?.outcome === "dropped" && !mentionsId(body, redirect.id)) {
      const flat = shownText(body).toLowerCase();
      const wanted = title?.replace(/\s+/g, " ").trim().toLowerCase();
      const at = wanted && wanted.length >= 4 ? flat.indexOf(wanted) : -1;
      // A notice in this title's own listing is about this posting; one in another listing decides nothing.
      const marker = at < 0 ? closedMarker(flat) : closureForTitle(shownMarkup(body), title!);
      if (marker) return { live: false, reason: `redirected to ${finalUrl}, which says "${marker}"` };
      // The title alone may belong to a different requisition on the same list, so it earns an unconfirmed link, never a confirmed one.
      if (at >= 0) {
        return {
          live: true,
          blocked: true,
          reason: `unverified (redirected to ${finalUrl}, which shows the title but not posting ${redirect.id})`,
          finalUrl,
        };
      }
      return { live: false, reason: `redirected to ${finalUrl}, which no longer shows posting ${redirect.id}` };
    }
    // UltiPro answers 200 for a posting that is gone, so only the posting's own data on the page confirms it.
    if (isUltiproPosting(finalUrl)) {
      const page = readUltiproPage(html.slice(0, 1_000_000));
      if (page === "gone") return { live: false, reason: "the board no longer shows this posting" };
      if (page === "unreadable") {
        return { live: true, blocked: true, reason: "unverified (the page could not be read)", finalUrl };
      }
    }
    // Read from what a visitor sees, the same text that confirms a posting, so a script's unused "Job not found" cannot close a live one.
    if (looksClosed(shownText(body))) {
      return { live: false, reason: "page says the posting is closed" };
    }
    // A site page such as "Contact Us" can share words with the title a broken parse gave the job, so it never confirms one.
    const shell =
      isUltiproPosting(finalUrl) || listed || parseJobPostingJsonLd(html, [url, finalUrl], title)
        ? null
        : shellTitle(html, title);
    if (shell) {
      return {
        live: true,
        blocked: true,
        reason: `unverified (the page is "${shell}", not a posting)`,
        finalUrl,
        notPosting: shell,
      };
    }
    if (!isUltiproPosting(finalUrl) && !showsPosting(html, [url, finalUrl], title, listed)) {
      return { live: true, blocked: true, reason: "unverified (the page does not show this job)", finalUrl };
    }
    return { live: true, finalUrl };
  } catch (error) {
    log.debug("liveness check failed", { url, error: String(error) });
    // Cut off by the caller's own time limit, which says nothing about the posting.
    if (isAbortError(error) && currentDeadline()?.aborted) {
      return { live: true, blocked: true, reason: "unverified (out of time)" };
    }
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
  /** Links that led to a site page such as "Contact Us" instead of a posting, with that page's title. */
  notPostings?: Array<{ url: string; page: string }>;
}

/** Checks a batch with bounded concurrency. `listed` holds the links a platform's own API returned in this run; a high-confidence date comes only from one. */
export async function filterLive(jobs: Job[], concurrency = 6, listed?: Set<string>): Promise<LivenessResult> {
  const verdicts = await mapLimit(jobs, concurrency, (job) =>
    checkLiveness(job.apply_url, job.title, job.freshness_confidence === "high" || listed?.has(job.apply_url)),
  );
  const live: Job[] = [];
  const dead: Array<{ job: Job; reason: string }> = [];

  let blocked = 0;
  let rateLimited = 0;
  const blockedUrls: string[] = [];
  const notPostings: Array<{ url: string; page: string }> = [];

  jobs.forEach((job, index) => {
    const verdict = verdicts[index];
    if (verdict.blocked) {
      blocked++;
      if (verdict.rateLimited) rateLimited++;
      blockedUrls.push(job.apply_url);
    }
    if (verdict.notPosting) notPostings.push({ url: job.apply_url, page: verdict.notPosting });
    if (verdict.live) live.push(job);
    else dead.push({ job, reason: verdict.reason ?? "unknown" });
  });

  return { live, dead, blocked, blockedUrls, rateLimited, notPostings };
}

/** Says which returned links led to a site page instead of a posting, so a reader is told why they are unconfirmed and that their titles come from the search. */
export function notPostingWarning(found: Array<{ url: string; page: string }>): string {
  const list = found.map(({ url, page }) => `${url} ("${page}")`).join(", ");
  return `${found.length} returned link(s) led to a site page rather than a posting, so they are unconfirmed: ${list}. Their titles come from the search, not the page; do not present them as confirmed openings.`;
}
