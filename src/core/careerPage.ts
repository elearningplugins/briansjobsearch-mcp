import { createHash } from "node:crypto";
import { httpText } from "./http.js";
import { jobId } from "./normalize.js";
import { dedupe } from "./dedupe.js";
import { widenRoles } from "./roleSynonyms.js";
import { stripTags } from "./entities.js";
import { titleMatches, decodeEntities } from "./expandBoards.js";
import { parseJobPostingsJsonLd, salaryFromLd, isRemote } from "../enrich/page.js";
import { assertPublicHttpUrl, UnsafeUrlError } from "./safeUrl.js";
import { log } from "../log.js";
import { isDayOnly } from "./isoDate.js";
import { placeInWindow } from "./freshness.js";
import { resultLimit } from "./resultLimit.js";
import type { Job } from "./types.js";
import { classifyWorkplace, remoteForWorkplace } from "./location.js";

/**
 * Reads a company's own careers page, when the company has no ATS board.
 *
 * Everything else here reaches jobs through an applicant tracking system, which
 * leaves out every employer that publishes its openings on its own site. That
 * is not a small remainder: a survey of one open-source job crawler's registry
 * found 1,963 of its 6,575 configured boards were employer-hosted pages rather
 * than ATS boards, and none of them are reachable by any other route in this
 * tool.
 *
 * Most of them are readable anyway, because Google Jobs requires schema.org
 * `JobPosting` markup to list a role — so the employer publishes title, company,
 * location and, crucially, `datePosted` in the page itself. That is the
 * employer's own statement of when the job went up, which is the same bar an
 * ATS API clears and the reason this earns "high" confidence where a search
 * engine's crawl date never could.
 *
 * Still no crawl: one page, fetched when asked, nothing stored.
 */

/** A page can be large; the structured data is always near the top or bottom. */
const MAX_PAGE_BYTES = 2_000_000;

/**
 * Postings followed from one listing page.
 *
 * A listing page rarely carries the markup itself — a survey of ten
 * employer-hosted boards found none of them did — because the structured data
 * lives on each posting's own page. Following the links is the only way to
 * reach those without a browser, so it is allowed, and bounded hard: this is a
 * lookup that costs a dozen requests, not a crawler.
 */
export const MAX_FOLLOWED_PAGES = 12;

/** File extensions a job posting never has. */
const ASSET = /\.(css|js|mjs|json|png|jpe?g|gif|svg|webp|ico|pdf|docx?|xlsx?|zip|mp4|woff2?|ttf)($|\?)/i;

/**
 * Links on a listing page that look like individual postings.
 *
 * Same host only: following offsite would turn a lookup into a crawl of
 * somebody else's website. A path that merely mentions jobs — `/job-alerts/`,
 * `/job-search/` — is the listing's own furniture rather than a posting, so a
 * link has to look like it identifies *one* role.
 */
export function jobLinksIn(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  const out = new Set<string>();

  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) {
    const href = match[1]!;
    if (/^(javascript|mailto|tel):/i.test(href) || ASSET.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (url.pathname === base.pathname) continue;

    // A posting's path names the role or its id, beyond the section it sits in.
    const segments = url.pathname.split("/").filter(Boolean);
    const sectionAt = segments.findIndex((s2) =>
      /^(jobs?|careers?|vacanc(y|ies)|positions?|opportunit(y|ies)|stellen|offres)$/i.test(s2),
    );
    if (sectionAt < 0 || segments.length <= sectionAt + 1) continue;

    url.hash = "";
    out.add(url.toString());
  }
  return [...out];
}

/** Squeezes description markup into something worth showing a person. */
function snippetFrom(value: unknown): string {
  if (typeof value !== "string") return "";
  // Entities, then every tag, then entities once more for markup escaped twice, as board descriptions are read.
  return decodeEntities(stripTags(decodeEntities(value), " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

/** Flattens schema.org's several shapes of place into one line of text. */
function locationOf(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(locationOf).filter(Boolean).join("; ");
  const node = value as Record<string, unknown>;
  const address = node.address ?? node;
  if (typeof address === "string") return address;
  const { addressLocality, addressRegion, addressCountry } = (address ?? {}) as Record<string, unknown>;
  return [addressLocality, addressRegion, addressCountry].filter((part) => typeof part === "string" && part).join(", ");
}

/** One posting a careers page states, with what grouping and the window need to know about it. */
interface CareerPosting {
  job: Job;
  /** When the employer says the posting ends, or NaN when it does not say. */
  expires: number;
  /** Whether the markup gave the posting its own link, rather than leaving it at the page's. */
  ownUrl: boolean;
  /** What makes it one requisition: its own link, or the shared link with what it states. */
  identity: string;
}

/** The first posting of each requisition, kept after the filters have run so an expired or stale copy cannot stand in for a live one. */
function firstOfEach(postings: CareerPosting[]): CareerPosting[] {
  const seen = new Set<string>();
  return postings.filter(({ identity }) => !seen.has(identity) && Boolean(seen.add(identity)));
}

const CONFIDENCE_RANK = { high: 2, medium: 1, low: 0 } as const;

/** Jobs from several pages with each posting once: one link, title and place is one posting whichever page stated it, and the copy with the surest date is kept. */
export function combineCareerJobs(jobs: Job[]): Job[] {
  const best = new Map<string, Job>();
  for (const job of jobs) {
    const key = `${jobId(job.apply_url)}|${job.title.trim().toLowerCase()}|${job.location.trim().toLowerCase()}`;
    const held = best.get(key);
    if (!held || CONFIDENCE_RANK[job.freshness_confidence] > CONFIDENCE_RANK[held.freshness_confidence])
      best.set(key, job);
  }
  return [...best.values()];
}

/** Every posting a careers page states, each kept apart: grouping waits until the window and filters have run. */
function careerPostings(html: string, pageUrl: string): CareerPosting[] {
  const out: CareerPosting[] = [];
  const stated = parseJobPostingsJsonLd(html)
    .filter((posting) => posting?.title)
    .map((posting) => ({ posting, url: statedUrl(posting.url, pageUrl) }));
  // A link several postings on the page share is a landing page, not any one posting's own address.
  const uses = new Map<string, number>();
  for (const { url } of stated) if (url) uses.set(jobId(url), (uses.get(jobId(url)) ?? 0) + 1);

  for (const { posting, url } of stated) {
    const applyUrl = url ?? pageUrl;
    const ownUrl = url !== null && uses.get(jobId(url)) === 1;

    const stamp = typeof posting.datePosted === "string" ? Date.parse(posting.datePosted) : Number.NaN;
    const dayOnly = isDayOnly(posting.datePosted);
    const company =
      typeof posting.hiringOrganization === "string"
        ? posting.hiringOrganization
        : (posting.hiringOrganization?.name ?? "");
    const location = locationOf(posting.jobLocation);
    const workplace = classifyWorkplace(posting.jobLocationType, `${location} ${String(posting.title)}`);
    const title = decodeEntities(String(posting.title));
    const posted_at = Number.isNaN(stamp) ? null : new Date(stamp).toISOString().slice(0, dayOnly ? 10 : undefined);
    // Postings that share the page's link are told apart by what each states, so three openings on one page stay three.
    const identity = ownUrl ? jobId(applyUrl) : `${jobId(applyUrl)}#${title}|${location}|${posted_at ?? ""}`;

    out.push({
      ownUrl,
      identity,
      expires: typeof posting.validThrough === "string" ? Date.parse(posting.validThrough) : Number.NaN,
      job: {
        // Hashed whole, since a job id ignores a link's fragment and three postings on one page would share one id.
        id: ownUrl ? identity : createHash("sha256").update(identity).digest("hex").slice(0, 16),
        // JSON-LD is embedded in HTML and routinely carries entities with it.
        title,
        company: decodeEntities(String(company ?? "")),
        location,
        workplace,
        remote: remoteForWorkplace(workplace, isRemote(posting.jobLocationType, location, String(posting.title))),
        posted_at,
        // The employer's own statement, in markup kept for Google; a day alone cannot support an age in hours, and an undated posting is never offered as fresh.
        freshness_confidence: Number.isNaN(stamp) ? "low" : dayOnly ? "medium" : "high",
        source: "web",
        apply_url: applyUrl,
        snippet: snippetFrom(posting.description),
        // Only what the markup states outright; nothing inferred from prose.
        salary: salaryFromLd(posting.baseSalary),
      },
    });
  }
  return out;
}

/** The posting's stated link resolved against the page, or null when it states none or one that cannot be read. */
function statedUrl(url: unknown, pageUrl: string): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    return new URL(url, pageUrl).toString();
  } catch {
    // A malformed url in the markup is not a reason to lose the posting; the page it was found on is still where a person can apply.
    return null;
  }
}

/** Every posting a careers page states, as jobs, one per requisition. */
export function jobsFromCareerPage(html: string, pageUrl: string): Job[] {
  return firstOfEach(careerPostings(html, pageUrl)).map((posting) => posting.job);
}

export interface CareerPageOptions {
  /**
   * Follow the page's own links when it states no postings itself, which is
   * the usual case for a listing page. Bounded by MAX_FOLLOWED_PAGES.
   */
  follow?: boolean;
  roles?: string[];
  widen_roles?: boolean;
  freshness_hours?: number;
  include_undated?: boolean;
  limit?: number;
  now?: number;
  fetch?: (url: string) => Promise<{ ok: boolean; status: number; text: string }>;
}

export interface CareerPageResult {
  jobs: Job[];
  warnings: string[];
  meta: { url: string; postings_seen: number; returned: number; pages_followed: number; elapsed_ms: number };
}

/** Fetches one careers page and returns the postings it states. */
export async function expandCareerPage(url: string, opts: CareerPageOptions = {}): Promise<CareerPageResult> {
  const started = Date.now();
  const now = opts.now ?? Date.now();
  const warnings: string[] = [];
  if (!opts.fetch) {
    try {
      await assertPublicHttpUrl(url);
    } catch (error) {
      const reason = error instanceof UnsafeUrlError ? error.message : String(error);
      return {
        jobs: [],
        warnings: [reason],
        meta: { url, postings_seen: 0, returned: 0, pages_followed: 0, elapsed_ms: Date.now() - started },
      };
    }
  }
  const fetchPage =
    opts.fetch ??
    (async (target: string) => {
      const res = await httpText(target, { timeoutMs: 20_000, retries: 1, publicOnly: true });
      return { ok: res.ok, status: res.status, text: res.text.slice(0, MAX_PAGE_BYTES) };
    });

  let page: { ok: boolean; status: number; text: string };
  try {
    page = await fetchPage(url);
  } catch (error) {
    return {
      jobs: [],
      warnings: [`Could not read ${url}: ${String(error)}`],
      meta: { url, postings_seen: 0, returned: 0, pages_followed: 0, elapsed_ms: Date.now() - started },
    };
  }
  if (!page.ok) {
    return {
      jobs: [],
      warnings: [`${url} answered ${page.status}.`],
      meta: { url, postings_seen: 0, returned: 0, pages_followed: 0, elapsed_ms: Date.now() - started },
    };
  }

  const all = careerPostings(page.text, url);
  let followed = 0;

  // The listing said nothing itself, which is normal — the markup lives on each
  // posting's own page. Follow a bounded number of them.
  if (!all.length && opts.follow) {
    const links = jobLinksIn(page.text, url).slice(0, MAX_FOLLOWED_PAGES);
    for (const link of links) {
      try {
        const detail = await fetchPage(link);
        followed++;
        if (detail.ok) all.push(...careerPostings(detail.text, link));
      } catch (error) {
        // One unreachable posting is not a reason to abandon the others.
        log.debug("followed page failed", { link, error: String(error) });
      }
    }
    if (links.length === MAX_FOLLOWED_PAGES) {
      warnings.push(
        `Followed the first ${MAX_FOLLOWED_PAGES} posting link(s) on ${url}; there may be more. ` +
          "This reads a page, it does not crawl a site.",
      );
    }
  }

  if (!all.length) {
    // "We could not read this page" and "this company is not hiring" are very
    // different facts, and only one of them is about the company.
    warnings.push(
      `${url} states no schema.org JobPosting data, so its openings cannot be read here. ` +
        "That is a fact about the page, not about whether the company is hiring.",
    );
  }

  const asked = (opts.roles ?? []).filter((r) => r.trim());
  const roles = opts.widen_roles === false ? asked : widenRoles(asked);
  const hours = opts.freshness_hours ?? 24;

  // Each requisition meets the role, expiry and date tests on its own, so an old or expired one cannot stand in for a fresh one that shares its label.
  let expired = 0;
  let offRole = 0;
  let outOfWindow = 0;
  let undatedLeft = 0;
  const eligible = all.filter(({ job, expires }) => {
    if (roles.length && !titleMatches(job.title, roles)) {
      offRole++;
      return false;
    }
    if (expires < now) {
      expired++;
      return false;
    }
    const place = placeInWindow(job.posted_at, hours, now);
    if (place === "undated") {
      if (opts.include_undated ?? true) return true;
      undatedLeft++;
      return false;
    }
    if (place !== "inside") outOfWindow++;
    return place === "inside";
  });
  if (expired) warnings.push(`Left out ${expired} posting(s) on ${url} that the employer marked as expired.`);
  // An empty answer from a page that did list jobs says why, so it is not read as the company not hiring.
  if (all.length && !eligible.length) {
    const why = [
      offRole && `${offRole} did not match the roles asked for`,
      outOfWindow && `${outOfWindow} were posted outside the ${hours}-hour window`,
      undatedLeft && `${undatedLeft} had no date`,
    ].filter(Boolean);
    warnings.push(
      `Read ${all.length} posting(s) on ${url}, but none were kept: ${why.join("; ") || "all were marked expired"}. Widen the roles or the window to see them.`,
    );
  }

  // Grouped only now, from what is eligible: postings without their own link are told apart by what they state, and are not merged on the page's shared address.
  const single = firstOfEach(eligible);
  const kept = [
    ...dedupe(single.filter((posting) => posting.ownUrl).map((posting) => posting.job)),
    ...single.filter((posting) => !posting.ownUrl).map((posting) => posting.job),
  ];
  kept.sort((a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"));
  const returned = kept.slice(0, resultLimit(opts.limit, 50));
  log.info("career page read", { url, seen: all.length, returned: returned.length });

  return {
    jobs: returned,
    warnings,
    meta: {
      url,
      postings_seen: all.length,
      returned: returned.length,
      pages_followed: followed,
      elapsed_ms: Date.now() - started,
    },
  };
}
