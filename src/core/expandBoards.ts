import { ashbyPay } from "../enrich/ashby.js";
import { leverApiHost, leverPay } from "../enrich/lever.js";
import { postedMoment } from "./freshness.js";
import { isDayOnly, isoDate, postedDate } from "./isoDate.js";
import { resultLimit } from "./resultLimit.js";
import { ultiproLocation } from "./ultipro.js";
import { dedupe, dedupeExact, collapseLocationSpread, LOCATION_SPREAD_MAX } from "./dedupe.js";
import { excludedBoardReason } from "./sources.js";
import { RequestCache, cacheTtlFromEnv } from "./requestCache.js";
import { BlockedError, httpFetch, httpText, isAbortError, mapLimit, RateLimitedError, TransientError } from "./http.js";
import { jobId } from "./normalize.js";
import { decodeEntities, plainText } from "./entities.js";
import { onDomain } from "./onDomain.js";
import { extractSalary } from "../enrich/salary.js";
import { workdayDetailUrl } from "../enrich/workday.js";
import { locationText, parseJobPostingJsonLd, salaryFromLd } from "../enrich/page.js";
import { log } from "../log.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  fieldFormOf,
  looseSpellings,
  normalizeTitle,
  roleSpellings,
  shortFormsOf,
  singularWord,
  typoOf,
} from "./titleEquivalents.js";
import { currentDeadline, withDeadline } from "./deadline.js";
import { setTimeout as delay } from "node:timers/promises";
import { type JsonRecord, isRecord, list, rec, records, text } from "./json.js";
import { classifyWorkplace, countryFromAlpha2, locationJudge, parseLocation, remoteForWorkplace } from "./location.js";
import { queryRoles, widenRoles, type RoleBreadth } from "./roleSynonyms.js";
import { resolveBoards } from "./resolveBoard.js";
import { nameIsToken } from "./boardIdentity.js";
import { fetchApple } from "./apple.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { catalogName } from "./catalog.js";
import {
  cachedPostings,
  cachedUnreachable,
  forgetUnreachable,
  rememberPostings,
  rememberUnreachable,
} from "./boardCache.js";
import {
  assertZohoHost,
  isZohoCareersPortal,
  parseZohoCompanyName,
  parseZohoDateOpened,
  parseZohoJobsList,
  splitZohoToken,
  ZOHO_OWN_DOMAIN,
  ZOHO_REGIONS,
  zohoHost,
  zohoDay,
  zohoPublishedJobs,
  zohoTitleSlug,
} from "./zoho.js";
import { assertBoardHost } from "./safeUrl.js";
import { oracleEmployer } from "./oracle.js";
import { gemBoard, gemBoardName, gemPost, gemPosting, parseGemUrl } from "./gem.js";
import type { Job, Workplace } from "./types.js";

// Re-exported so the readers that already import these from here keep working.
export { decodeEntities, splitZohoToken, ZOHO_REGIONS, zohoHost };

/**
 * The ATS platforms that publish a whole board *with a publish timestamp*. The
 * timestamp is the requirement: a board that cannot be dated cannot answer
 * "posted today", which is the only question this tool exists to answer.
 *
 * Reaching one is not always a single request. BambooHR was written off here
 * for exactly that reason — its board listing really does state no date — but
 * the date is on the per-posting detail endpoint, so it costs one request each
 * rather than none. That is the same bargain Rippling and Workday already make.
 */
/**
 * Shared by every board fetch. Coalescing is always on — the salary pass fires
 * five concurrent lookups at the same board, and without it each one opened its
 * own connection. Reuse beyond that needs BJS_CACHE_TTL_MS, because a stale
 * board is a missed job and this tool exists to not miss jobs.
 */
const boardCache = new RequestCache(cacheTtlFromEnv());

/** Fetches through the shared cache, returning parsed JSON. */
async function cachedJson<T>(url: string, init?: Parameters<typeof httpFetch>[1]): Promise<T | null> {
  const res = await boardCache.run(url, () => httpText(url, init));
  if (!res.ok) return null;
  try {
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

/**
 * First path segments that are a platform talking about itself.
 *
 * Reading links out of prose finds these constantly — Hacker News comments
 * yielded jobs.ashbyhq.com/blog and /careers, which are Ashby writing about
 * itself, and a board named "blog" answers nothing while costing a request on
 * every sweep for ever. Kept deliberately short: "notion", "discord" and
 * "careerbuilder" are all real boards, and a longer list starts eating them.
 */
const RESERVED_PATHS = new Set([
  "blog",
  "careers",
  "career",
  "about",
  "pricing",
  "privacy",
  "terms",
  "legal",
  "login",
  "signin",
  "signup",
  "search",
  "help",
  "support",
  "docs",
  "api",
  "embed",
  "static",
  "assets",
  "images",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
]);

/** join.com serves five jobs a page; cap the paging so one board cannot run away. */
const MAX_JOIN_PAGES = 20;

/** Rippling needs one page fetch per posting, so the batch is bounded. */
const MAX_RIPPLING_DATE_LOOKUPS = 40;

/** Readers whose result depends on the titles asked for, so a cached read is only reused for the same titles. */
// Every reader that spends a detail budget by role belongs here, or a read for one role is served to a search for another.
const ROLE_SHAPED_READS = new Set<string>(["apple", "rippling", "join", "jobvite", "bamboohr", "pinpoint"]);

/** BambooHR dates postings only on the detail endpoint, so likewise. */
const MAX_BAMBOOHR_DATE_LOOKUPS = 40;

/** Pinpoint dates postings only on the posting page, so likewise again. */
const MAX_PINPOINT_DATE_LOOKUPS = 40;

/**
 * How far ahead of `now` a day-resolution stamp may legitimately sit. Those
 * boards state a calendar day in the employer's timezone, which we read as
 * 00:00Z; the furthest-east zone is UTC+14, plus an hour of clock slack.
 */
const MAX_DAY_RESOLUTION_SKEW_MS = 15 * 3_600_000;

/**
 * Zoho dates postings only on the detail page (`Date_Opened`), and those pages
 * are large. Cap how many we open once roles have already narrowed the list.
 */
const MAX_ZOHO_DATE_LOOKUPS = 40;

/**
 * The platforms whose whole board can be read back with a publish timestamp.
 * Exported as a value, not only a type, so the MCP schema can validate a
 * `source` against the same list the expander dispatches on — one definition,
 * so a new platform cannot be reachable in the core and rejected at the wire.
 */
export const BOARD_SOURCES = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "breezy",
  "workday",
  "rippling",
  "paylocity",
  "join",
  "ultipro",
  "personio",
  "jobvite",
  "adp",
  "oracle",
  "jazzhr",
  "isolved",
  "jobscore",
  "gohire",
  "bamboohr",
  "applicantpro",
  "trakstar",
  "pinpoint",
  "teamtailor",
  "recruitee",
  "workable",
  "jobdiva",
  "zoho",
  "apple",
  "dayforce",
  "gem",
] as const;

export type BoardSource = (typeof BOARD_SOURCES)[number];

/** Platforms whose payload names the employer, so a posting's company is the board's own statement. */
const STATES_EMPLOYER: ReadonlySet<BoardSource> = new Set([
  "greenhouse",
  "smartrecruiters",
  "breezy",
  "jobscore",
  "workable",
  "zoho",
]);

export interface BoardRef {
  source: BoardSource;
  /**
   * The board token. Usually the company slug; for Workday it is
   * "<tenant>.<wdN>/<site>", and for Paylocity the UUID that its URLs use —
   * the human-readable name in those URLs is decorative.
   */
  token: string;
  /** The employer the catalog records for this board, when the board came from it. */
  name?: string;
  /** "eu" when a link or a resolution showed the board is on Lever's EU instance; a board without it tries the global instance first, then the EU one. */
  region?: "eu";
}

export interface ExpandBoardsInput {
  /** Search-result URLs to take board tokens from. */
  urls?: string[];
  /** Boards to pull directly, when you already know them. */
  boards?: BoardRef[];
  /**
   * Company names to resolve to boards before expanding.
   *
   * The way in when search never revealed the company. A board whose indexed
   * postings do not match your query is invisible to search, and so is
   * everything on it — Alteva RCM's board carries 39 postings, almost all
   * medical coding, so no QA search reached it while two QA roles sat there.
   * Naming the company resolves the token directly.
   */
  companies?: string[];
  /**
   * Skills or technologies to match against the posting's text as well as its
   * title — "playwright", "kubernetes", "section 508".
   *
   * Union with `roles`, not intersection: a posting is kept when it matches
   * either. Searching a skill is a different question from searching a title,
   * and the honest answer to "who is using Playwright" spans QA automation and
   * frontend engineering alike.
   *
   * Only Greenhouse serves description text in its board listing today, so this
   * is where the coverage is; other platforms match on title only and say so.
   */
  keywords?: string[];
  /**
   * How far widening is allowed to reach: "broad" (default, every adjacent
   * title) or "near" (only titles that name the same job).
   *
   * "near" is for a caller who would rather miss a posting than sift hardware
   * and manufacturing roles out of a software search — measured on Greenhouse,
   * widening "QA Engineer" broadly turns 104 postings into 675.
   */
  role_breadth?: RoleBreadth;
  freshness_hours?: number;
  /** Keep only postings whose title matches one of these terms. */
  roles?: string[];
  /**
   * Also match titles adjacent to `roles` — "QA" additionally matching
   * "Software Engineer in Test", and so on. The board is already fetched in
   * full, so a wider title match costs no extra requests and only ever finds
   * more. Default true; pass false for exactly the titles given.
   */
  widen_roles?: boolean;
  /** The titles the caller wrote, when `roles` arrives already widened, so a capped read dates those first. */
  asked_roles?: string[];
  exclude?: string[];
  /** A place, e.g. "United States"; postings stated to be in another country are left out, as find_jobs does. */
  location?: string;
  /**
   * `true` keeps remote postings; `false` keeps non-remote postings, including
   * hybrid and unknown postings with a false fallback. Omit for both.
   * Known workplace classifications determine the flag; unknown classifications
   * retain the platform flag or location/title fallback.
   */
  remote?: boolean;
  /** Maximum jobs to return. Default 50; **0 means no limit**. */
  limit?: number;
  /**
   * Also return postings the board gave no date for, rather than dropping them.
   * They come back with `posted_at: null` and low confidence — a platform not
   * publishing a date says nothing about whether the job is new, and a real
   * opening is worth surfacing as undated rather than not at all.
   */
  /**
   * Return postings whose platform publishes no date. Default true: they are
   * real openings, marked `posted_at: null` with low confidence rather than
   * given a guessed date. Pass false for a strictly dated set.
   */
  include_undated?: boolean;
  /**
   * Internal. Skip the pay lookup here because the caller will run it later.
   *
   * Not a way to turn pay off — there is none, and there should not be: a
   * posting that states its salary and reports none is simply wrong. It exists
   * for the catalog sweep, which reads a page of boards, discards most of what
   * it finds against the next page, and so would be buying pay for jobs nobody
   * will ever see. A caller that sets this owes the survivors an
   * `attachSalaries` pass of its own; the sweep does exactly that at the end.
   */
  defer_salary?: boolean;
  /** False for internal callers that check each posting themselves: same-labelled requisitions stay separate rows until those checks have run. */
  group_requisitions?: boolean;
  /** Receives each warning about a board that was not fully read, so a caller that keeps only the jobs can still report the gap. */
  onGap?: (warning: string) => void;
  /** Let a sweep collect refused boards and report any remaining gaps after retries. */
  onThrottled?: (board: BoardRef) => void;
  /** Hears of each board this call did not get to look at (throttled, a failing server or network, out of time) or could not parse, so a caller can tell those from a board that is not there. */
  onUnsettled?: (board: BoardRef, why: "throttled" | "failed" | "unread" | "unparseable") => void;
  /**
   * How stale a board's postings may be before it is fetched again.
   *
   * Zero — the default — means never reuse. This tool answers "what went up
   * today", and a board read ten minutes ago could have gained the very posting
   * the caller is looking for. A sweep passes something larger on purpose,
   * because reading a hundred thousand boards is already a snapshot taken over
   * an hour and a half.
   */
  max_age_ms?: number;
}

export interface ExpandBoardsResult {
  jobs: Job[];
  warnings: string[];
  meta: {
    boards: Array<{ source: BoardSource; token: string; postings: number; fresh: number; reachable: boolean }>;
    /** Boards that answered but could be read only in part, with why, so a sweep and its report can say the coverage is short. */
    boards_partial?: Array<{ source: BoardSource; token: string; reason: string }>;
    /**
     * Titles actually matched against, after widening. Reported so the caller
     * can see that asking for "QA" also matched "Software Engineer in Test",
     * rather than wondering why an unasked-for title came back.
     */
    roles_matched?: string[];
    /** Boards answered from memory rather than fetched again. */
    boards_cached?: number;
    /**
     * Boards a platform refused with HTTP 429, per platform.
     *
     * Separate from `boards`, and separate from unreachable, because it is a
     * fact about this run rather than about those boards: they are fine and we
     * asked too fast. It is reported as a count so a caller can say "this is a
     * sample of Workable" instead of "this is Workable".
     */
    boards_throttled?: Record<string, number>;
    /** Boards dropped before any request: a host that could not be confirmed public, or postings that are not distinct openings. */
    boards_rejected?: Array<{ source: BoardSource; token: string; reason: "unconfirmed_host" | "excluded" }>;
    boards_expanded: number;
    postings_seen: number;
    fresh: number;
    returned: number;
    elapsed_ms: number;
  };
}

/** A URL path's segments, decoded, or null when one carries a malformed percent escape. */
function decodedSegments(pathname: string): string[] | null {
  try {
    return pathname
      .split("/")
      .filter(Boolean)
      .map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
}

/** Pulls the board token out of a posting URL: a stale search result still points to a company, since search ranks new postings badly but shows who hires on which ATS. */
/** A token copied from documentation or a template ({slug}, <company>, ...) rather than a real board. */
function isPlaceholderToken(token: string): boolean {
  return /[{}<>]/.test(token) || /^[.\u2026]+$/.test(token);
}

export function boardFromUrl(url: string): BoardRef | null {
  const ref = boardRefFromUrl(url);
  return ref && !isPlaceholderToken(ref.token) ? ref : null;
}

/** A locale code such as en, en-GB or pt-br that some platforms put before the company. */
const LOCALE_SEGMENT = /^[a-z]{2}(?:[-_][a-z]{2})?$/i;

/** A locale with a region, such as en-GB, which is never a company's slug. */
const REGIONAL_LOCALE = /^[a-z]{2}[-_][a-z]{2}$/i;

function boardRefFromUrl(url: string): BoardRef | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = decodedSegments(parsed.pathname);
  // A path with a malformed escape (jobs.lever.co/%) names no board we could trust, and must not throw out of a crawl or a search.
  if (!segments) return null;
  // Only meaningful where the company *is* the first path segment. Elsewhere
  // — BambooHR's /careers, JobScore's /careers/<token> — the path is the
  // platform's own routing and says nothing about the company.
  const token = segments[0] && RESERVED_PATHS.has(segments[0].toLowerCase()) ? undefined : segments[0];

  // No path is required. On the platforms that put the company in the hostname,
  // the board's own front page names the board as well as any posting link
  // does — and a search hit at a board root is exactly as good a pointer to a
  // company as a stale posting is. Demanding a path segment discarded them.
  // Each path-token platform below guards `token` for itself instead.

  if (onDomain(host, "greenhouse.io")) {
    // Greenhouse's embed pages name the board as ?for=<token>, the board list and one posting alike.
    const embedFor = segments[0]?.toLowerCase() === "embed" ? parsed.searchParams.get("for")?.trim() : undefined;
    if (embedFor) return { source: "greenhouse", token: embedFor };
    // job-boards.eu.greenhouse.io is Greenhouse's EU host and serves boards the
    // same way. It was not listed, so every posting on it resolved to no board
    // at all — and a job whose board cannot be named also loses its pay, because
    // the salary lookup derives the token from this URL.
    if (
      token &&
      (host === "boards.greenhouse.io" ||
        host === "job-boards.greenhouse.io" ||
        host === "boards.eu.greenhouse.io" ||
        host === "job-boards.eu.greenhouse.io")
    ) {
      return { source: "greenhouse", token };
    }
    return null;
  }
  // jobs.gem.com/<board>/<posting id>; the board's vanity path is the token its API takes.
  if (host === "jobs.gem.com") return token ? { source: "gem", token } : null;
  if (onDomain(host, "lever.co")) {
    if (!token) return null;
    return /(^|\.)eu\.lever\.co$/.test(host) ? { source: "lever", token, region: "eu" } : { source: "lever", token };
  }
  if (onDomain(host, "ashbyhq.com")) {
    // Ashby's API URL names the board after /job-board/; read as a board page it made a 404 board, "posting-api".
    if (host === "api.ashbyhq.com") {
      const at = segments.indexOf("job-board");
      const org = at >= 0 ? segments[at + 1] : undefined;
      return org ? { source: "ashby", token: org } : null;
    }
    return token && token.toLowerCase() !== "posting-api" ? { source: "ashby", token } : null;
  }
  // careers.smartrecruiters.com/<company> is the same board's own front page.
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") {
    // One-click apply links name the company after /oneclick-ui/company/.
    if (segments[0]?.toLowerCase() === "oneclick-ui") {
      return segments[1]?.toLowerCase() === "company" && segments[2]
        ? { source: "smartrecruiters", token: segments[2] }
        : null;
    }
    return token ? { source: "smartrecruiters", token } : null;
  }
  if (host === "jobs.dayforcehcm.com") {
    // Current URLs are /<locale>/<tenant>/<board>/jobs/<id>; older links omit
    // the locale. The board code is not needed by the anonymous tenant feed.
    const tenant = /^[a-z]{2}-[A-Z]{2}$/.test(segments[0] ?? "") ? segments[1] : segments[0];
    return tenant && !RESERVED_PATHS.has(tenant.toLowerCase()) ? { source: "dayforce", token: tenant } : null;
  }
  if (host === "ats.rippling.com") {
    // Localized boards put the locale first (ats.rippling.com/en-GB/<company>/jobs); two-letter companies are real, so a bare "fr" is a locale only when a company follows it.
    const next = segments[1] && !/^jobs?$/i.test(segments[1]) ? segments[1] : undefined;
    const localized = token && (REGIONAL_LOCALE.test(token) || (LOCALE_SEGMENT.test(token) && next));
    const company = localized ? next : token;
    return company ? { source: "rippling", token: company } : null;
  }
  // ADP serves boards from two hosts: workforcenow keys the account on a cid
  // query parameter, myjobs puts it in the path.
  if (host === "myjobs.adp.com") {
    return token ? { source: "adp", token } : null;
  }
  if (host === "workforcenow.adp.com") {
    const cid = parsed.searchParams.get("cid");
    return cid ? { source: "adp", token: cid } : null;
  }
  if (host === "join.com" && segments[0] === "companies" && segments[1]) {
    return { source: "join", token: segments[1] };
  }
  // Personio publishes from .de and .com alike; 2,082 catalogued boards use
  // the .com host, and matching only .de left every one unaddressable.
  if (/\.jobs\.personio\.(de|com)$/.test(host)) {
    return { source: "personio", token: host.replace(/\.jobs\.personio\.(de|com)$/, "") };
  }
  if (host === "jobs.jobvite.com" && segments[0]) {
    // jobs.jobvite.com/job/<id> names a posting, not a company board — the company
    // sits in the first segment on real boards (jobs.jobvite.com/<company>/job/...).
    if (segments[0] === "job") return null;
    // jobs.jobvite.com/careers/<company> is the same board under a routing prefix.
    if (segments[0].toLowerCase() === "careers") return segments[1] ? { source: "jobvite", token: segments[1] } : null;
    return { source: "jobvite", token: segments[0] };
  }
  // Oracle HCM: the host names the tenant and one tenant may run several career
  // sites, so both belong in the token.
  if (host.endsWith(".oraclecloud.com")) {
    const siteIndex = segments.findIndex((s2) => s2.toLowerCase() === "sites");
    const site = siteIndex >= 0 ? segments[siteIndex + 1] : undefined;
    return { source: "oracle", token: `${host}:${site ?? "CX_1"}` };
  }
  if (host.endsWith(".applytojob.com")) {
    return { source: "jazzhr", token: host.replace(/\.applytojob\.com$/, "") };
  }
  if (host === "jobs.gohire.io" && segments[0]) return { source: "gohire", token: segments[0] };
  if (host === "careers.jobscore.com" && segments[0] === "careers" && segments[1]) {
    return { source: "jobscore", token: segments[1] };
  }
  if (host.endsWith(".isolvedhire.com")) {
    return { source: "isolved", token: host.replace(/\.isolvedhire\.com$/, "") };
  }
  // UKG kept the UltiPro board shape when it rebranded the host.
  if (onDomain(host, "ultipro.com") || host.endsWith(".rec.pro.ukg.net")) {
    // /<tenant>/JobBoard/<uuid>
    const boardIndex = segments.findIndex((s2) => s2.toLowerCase() === "jobboard");
    return boardIndex > 0 && segments[boardIndex + 1]
      ? { source: "ultipro", token: `${segments[0]}/${segments[boardIndex + 1]}` }
      : null;
  }
  if (host === "recruiting.paylocity.com") {
    // /recruiting/jobs/All/<uuid>/<name>/... — the uuid is the board.
    const uuid = segments.find((s2) => /^[0-9a-f-]{36}$/i.test(s2));
    return uuid ? { source: "paylocity", token: uuid } : null;
  }
  if (onDomain(host, "myworkdayjobs.com")) {
    // .../en-US/<site>/job/... — the tenant lives in the hostname.
    const tenantHost = host.replace(/\.myworkdayjobs\.com$/, "");
    // The API path /wday/cxs/<tenant>/<site>/... names the site fourth.
    if (segments[0] === "wday" && segments[1] === "cxs") {
      return segments[3] ? { source: "workday", token: `${tenantHost}/${segments[3]}` } : null;
    }
    // A leading locale (en-US, en-us, es, ar) precedes the site, but a two-letter site such as /aa or /co/job/... is itself the board.
    const leadingLocale = /^[a-z]{2}(-[a-z]{2})?$/i.test(segments[0] ?? "") && segments[1] && segments[1] !== "job";
    const path = leadingLocale ? segments.slice(1) : segments;
    // Skipping only the literal "job", not anything starting with it, keeps the 44 boards whose site is named "jobs".
    const site = path.find((s2) => !/^[a-z]{2}-[a-z]{2}$/i.test(s2) && s2 !== "job");
    // A dotted segment is a crawled file (robots.txt, llms.txt) or a truncated "..." display URL, never a site.
    return site && !site.includes(".") ? { source: "workday", token: `${tenantHost}/${site}` } : null;
  }
  // JobDiva hosts every client portal on its own numbered hosts, and keys the
  // board on an opaque "a" token that the portal URL carries in the open. So
  // unlike Bullhorn — whose public API is just as open but whose token lives in
  // a self-hosted config — a single posting link reveals the whole board.
  if (host.endsWith(".jobdiva.com")) {
    const account = parsed.searchParams.get("a");
    const prefix = host.slice(0, -".jobdiva.com".length);
    return account && /^[a-z0-9]+$/.test(prefix) ? { source: "jobdiva", token: `${prefix}:${account}` } : null;
  }
  // Workable serves both apply.workable.com/<account>/... and the account's own
  // <account>.workable.com; the bare apply host names no account, so a posting
  // link like apply.workable.com/j/<code> cannot say whose board it is.
  if (host === "apply.workable.com") {
    return segments[0] && segments[0] !== "j" ? { source: "workable", token: segments[0] } : null;
  }
  if (host.endsWith(".workable.com")) {
    const sub = host.slice(0, -".workable.com".length);
    // jobs.workable.com is Workable's own cross-company listing, not a board:
    // read as a token it becomes the company "jobs", which expands to nothing.
    return sub && sub !== "apply" && sub !== "www" && sub !== "jobs" ? { source: "workable", token: sub } : null;
  }
  if (host.endsWith(".teamtailor.com")) {
    const sub = host.slice(0, -".teamtailor.com".length);
    return sub && sub !== "www" ? { source: "teamtailor", token: sub } : null;
  }
  if (host.endsWith(".recruitee.com")) {
    const sub = host.slice(0, -".recruitee.com".length);
    return sub && sub !== "www" && sub !== "support" ? { source: "recruitee", token: sub } : null;
  }
  if (host.endsWith(".pinpointhq.com")) {
    const sub = host.slice(0, -".pinpointhq.com".length);
    return sub && sub !== "www" ? { source: "pinpoint", token: sub } : null;
  }
  // Trakstar Hire, formerly Recruiterbox — its own feeds still link to the old
  // domain, so postings are found under both names.
  if (host.endsWith(".hire.trakstar.com")) {
    const sub = host.slice(0, -".hire.trakstar.com".length);
    return sub ? { source: "trakstar", token: sub } : null;
  }
  if (host.endsWith(".recruiterbox.com")) {
    const sub = host.slice(0, -".recruiterbox.com".length);
    return sub && sub !== "www" ? { source: "trakstar", token: sub } : null;
  }
  if (host.endsWith(".applicantpro.com")) {
    const sub = host.slice(0, -".applicantpro.com".length);
    return sub && sub !== "www" ? { source: "applicantpro", token: sub } : null;
  }
  // BambooHR is subdomain-per-company too: <token>.bamboohr.com/careers/<id>.
  // The leading dot matters: without it the marketing site at bamboohr.com
  // reads as a board named "bamboohr.com", and "www" is stripped above.
  if (host.endsWith(".bamboohr.com")) {
    const sub = host.slice(0, -".bamboohr.com".length);
    return sub ? { source: "bamboohr", token: sub } : null;
  }
  // Apple runs its own careers platform for itself alone, so the token is
  // decorative — there is exactly one Apple board.
  if (host === "jobs.apple.com") {
    return segments.includes("details") ? { source: "apple", token: "apple" } : null;
  }
  // Zoho Recruit: <token>.zohorecruit.<region>/jobs/Careers, or /jobs/careers/<id>/...
  //
  // Zoho runs regional data centres, and a company's board lives on exactly
  // one of them — .in and .eu together hold more than a third of the boards
  // this tool knows about, and matching only .com made every one unreachable
  // while their URLs sat in the catalog going unused. The region therefore
  // belongs in the token, the way Workday's site and Oracle's do.
  for (const region of ZOHO_REGIONS) {
    const suffix = `.zohorecruit.${region}`;
    if (!host.endsWith(suffix)) continue;
    const sub = host.slice(0, -suffix.length);
    if (!sub || sub === "www") return null;
    return { source: "zoho", token: region === "com" ? sub : `${sub}:${region}` };
  }
  // Breezy puts the company in the subdomain, not the path. The leading dot
  // matters here as it does for BambooHR: breezy.hr itself is the vendor.
  if (host.endsWith(".breezy.hr")) {
    const sub = host.replace(/\.breezy\.hr$/, "");
    return sub && sub !== "app" ? { source: "breezy", token: sub } : null;
  }
  return null;
}

/** Workday states age as prose ("Posted Today", "Posted 2 Days Ago"), so the best it gives is a day; null for anything else, including "Posted 30+ Days Ago", which is a floor rather than a date (see workdayAgeFloor). */
export function parseWorkdayPostedOn(text: string | undefined, now = Date.now()): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/posted\s+today/.test(t)) return localStamp(now);
  if (/posted\s+yesterday/.test(t)) return localStamp(now - 86_400_000);
  const days = t.match(/posted\s+(\d+)\+?\s+days?\s+ago/);
  // A "30+" bucket is open-ended; treating it as exactly 30 would be a guess.
  if (days && !/\+/.test(days[0])) return localStamp(now - Number(days[1]) * 86_400_000);
  return null;
}

/** A moment written in this computer's own offset, so a "Posted Today" counted from its clock reads as its own day rather than tomorrow in UTC. */
export function localStamp(ms: number): string {
  const date = new Date(ms);
  const offset = -date.getTimezoneOffset();
  const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, "0");
  const zone = offset === 0 ? "Z" : `${offset > 0 ? "+" : "-"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${zone}`;
}

/** The earliest a "Posted 30+ Days Ago" posting can be, so a shorter window drops it unread; null for any other age. */
export function workdayAgeFloor(text: string | undefined, now = Date.now()): string | null {
  const floor = text?.toLowerCase().match(/posted\s+(\d+)\+\s+days?\s+ago/);
  return floor ? new Date(now - Number(floor[1]) * 86_400_000).toISOString() : null;
}

export interface RawPosting {
  title: string;
  company: string;
  location: string;
  posted_at: string | null;
  apply_url: string;
  snippet: string;
  /**
   * `true` keeps remote postings; `false` keeps non-remote postings, including
   * hybrid and unknown postings with a false fallback. Omit for both.
   * Known workplace classifications determine the flag; unknown classifications
   * retain the platform flag or location/title fallback.
   */
  remote?: boolean;
  /** How the job is worked, where the platform states it outright. */
  workplace?: Workplace | null;
  /** Pay text, where the platform states it outright. */
  salary?: string | null;
  /** True when the platform dates postings by day, not by timestamp. */
  dayResolutionOnly?: boolean;
  /**
   * The posting's own text, when the board hands it over in the listing.
   *
   * Only populated when a caller asks for keyword matching, because it is the
   * difference between a 40 KB board response and a 2 MB one.
   */
  text?: string;
  /** True when the page that states this posting's date refused the read (a 403, a 429, a challenge), so the date is unknown here rather than absent upstream. */
  date_refused?: boolean;
  /** True when the reader's per-board detail budget ran out before this posting's date page was read. */
  date_skipped?: boolean;
  /** When the employer last republished it: the posting is at least this old, and how much older only its own page says. */
  republished_at?: string | null;
  /** True when the feed states a date that is not one, so the posting is undated through bad data. */
  date_invalid?: boolean;
}

/** The board answered, but in markup this version cannot read: a parser gap, never evidence that the board is empty. */
export class UnparseableBoardError extends Error {
  constructor(source: string, token: string) {
    super(`${source}:${token} answered in a page format this version cannot read`);
    this.name = "UnparseableBoardError";
  }
}

/** Why a reader returned only part of a board, keyed by the array it returned, so a short read is reported instead of looking complete. */
const partialReads = new WeakMap<RawPosting[], string>();

/** Marks a reader's result as a partial read of its board, for the reason given. */
function partialRead(postings: RawPosting[], reason: string): RawPosting[] {
  partialReads.set(postings, reason);
  return postings;
}

/** Partial reads that a rate limit cut short, which a sweep can finish by asking again later. */
const throttledReads = new WeakSet<RawPosting[]>();

/** One page of a paged board API: its rows and the total the platform states, or the HTTP status of a refusal. */
/** One page of a board, or the HTTP status that refused it; `complete` says the platform has shown its last page when it states no total. */
type BoardPage<T> = { rows: T[]; total: number; complete?: boolean } | number;

/** What a paged board read retrieved, and why it stopped if it stopped short: the coverage every paged reader reports the same way. */
export interface PagedRead<T> {
  rows: T[];
  /** The number of postings the platform says the board holds, or 0 when it states none. */
  total: number;
  pages: number;
  /** Why reading stopped before every stated posting arrived; empty when the read is complete. */
  stoppedBy: string;
  /** Whether a rate limit stopped it, so a sweep can come back for the rest. */
  throttled: boolean;
}

/** Reads a paged board API until every posting it states has arrived; null when the first page is refused, and a short read says why rather than looking complete. */
export async function readPages<T>(
  maxPages: number,
  fetchPage: (offset: number) => Promise<BoardPage<T>>,
  idOf: (row: T) => string | undefined,
): Promise<PagedRead<T> | null> {
  const seen = new Map<string, T>();
  let total = 0;
  let offset = 0;
  let pages = 0;
  let stoppedBy = "";
  let throttled = false;
  for (;;) {
    if (pages >= maxPages) {
      stoppedBy = `stopped after ${maxPages} pages`;
      break;
    }
    let page: BoardPage<T>;
    try {
      // The body is read inside the guard, so a later page that breaks off or is not JSON keeps the pages already read.
      page = await fetchPage(offset);
    } catch (error) {
      if (!pages) throw error;
      // The run's time limit or a cancellation ends the read, but the pages already read are the board as far as it got, reported as partial rather than lost; any other abort is a failed page.
      if (isAbortError(error) && currentDeadline()?.aborted) {
        stoppedBy = "the time limit or a cancellation ended the read";
        break;
      }
      throttled = error instanceof RateLimitedError;
      stoppedBy = `a later page could not be read (${error instanceof Error ? error.message : String(error)})`;
      break;
    }
    if (typeof page === "number") {
      if (!pages) return null;
      stoppedBy = `a later page answered HTTP ${page}`;
      break;
    }
    pages++;
    if (page.total > total) total = page.total;
    const before = seen.size;
    for (const row of page.rows) seen.set(idOf(row) ?? `row-${seen.size}`, row);
    // A platform's total counts rows, and a row can repeat a posting already sent, so every stated row arriving completes the read; a whole page resent past the end does not.
    const rowsComplete = total > 0 && offset + page.rows.length >= total && page.rows.length <= total - offset;
    offset += page.rows.length;
    if (seen.size >= total || rowsComplete || page.complete) break;
    // An empty or repeated page means the platform will not hand over the rest, which is a short read, never the end of the board.
    if (!page.rows.length || seen.size === before) {
      stoppedBy = "the platform stopped returning new postings";
      break;
    }
  }
  return { rows: [...seen.values()], total, pages, stoppedBy, throttled };
}

/** Marks a paged read's postings partial or throttled as its coverage says, so every paged reader reports a short board alike. */
function pagedPostings<T>(read: PagedRead<T>, postings: RawPosting[], platform: string): RawPosting[] {
  if (read.throttled) throttledReads.add(postings);
  return read.stoppedBy
    ? partialRead(
        postings,
        `${read.stoppedBy}; read ${read.rows.length} of the ${read.total} postings ${platform} reports`,
      )
    : postings;
}

/** Detail reads refused in a row, with none answered, before a reader stops asking that host. */
const DETAIL_REFUSALS_BEFORE_STOP = 3;

const GOHIRE_EXPIRED = "expired";

/** A GoHire posting page's date, or GOHIRE_EXPIRED once its stated expiry has passed. */
export function goHirePageDate(html: string, url: string): string | null {
  const ld = parseJobPostingJsonLd(html, [url]);
  const until = ld?.validThrough ? Date.parse(ld.validThrough) : Number.NaN;
  if (Number.isFinite(until) && until < Date.now()) return GOHIRE_EXPIRED;
  return ldPostedDate(html, url);
}

/** A page's schema.org datePosted, kept as a bare day when the page states no time, so a day is never read as a timestamp. */
export function ldPostedDate(html: string, url: string): string | null {
  const stated = parseJobPostingJsonLd(html, [url])?.datePosted;
  return isDayOnly(stated) ? String(stated).trim() : isoDate(stated);
}

/** Reads each posting's own page for its date, marking refused reads as refused and stopping once the host has refused several in a row without ever answering. */
async function datesFromDetailPages<T>(
  items: T[],
  urlOf: (item: T) => string,
  parse: (html: string, url: string) => string | null,
): Promise<Array<{ date: string | null; refused: boolean }>> {
  let refusals = 0;
  let answered = 0;
  return mapLimit(items, 4, async (item) => {
    if (!answered && refusals >= DETAIL_REFUSALS_BEFORE_STOP) return { date: null, refused: true };
    try {
      const page = await httpFetch(urlOf(item), { timeoutMs: 15_000, retries: 0 });
      if (page.status === 401 || page.status === 403 || page.status === 429) {
        refusals++;
        return { date: null, refused: true };
      }
      if (!page.ok) return { date: null, refused: false };
      answered++;
      return { date: parse((await page.text()).slice(0, 400_000), urlOf(item)), refused: false };
    } catch (error) {
      if (isAbortError(error)) throw error;
      // A rate limit or a block is the host refusing; anything else says nothing about the posting's date either way.
      const refused = error instanceof RateLimitedError || error instanceof BlockedError;
      if (refused) refusals++;
      return { date: null, refused };
    }
  });
}

interface DayforcePosting {
  Title?: string;
  Description?: string;
  CompanyName?: string;
  ParentCompanyName?: string;
  JobDetailsUrl?: string;
  ApplyUrl?: string;
  City?: string;
  State?: string;
  Country?: string;
  DatePosted?: string;
  MinHiringRate?: number | null;
  MaxHiringRate?: number | null;
  HiringRate?: number | null;
  IsVirtualLocation?: boolean;
}

/** Formats Dayforce's numeric pay fields without inventing a currency. */
export function dayforcePay(job: DayforcePosting): string | null {
  const format = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const min = typeof job.MinHiringRate === "number" ? job.MinHiringRate : null;
  const max = typeof job.MaxHiringRate === "number" ? job.MaxHiringRate : null;
  if (min != null && max != null) return min === max ? format(min) : `${format(min)} – ${format(max)}`;
  if (min != null) return format(min);
  if (max != null) return format(max);
  return typeof job.HiringRate === "number" ? format(job.HiringRate) : null;
}

/**
 * Dayforce publishes a local-looking datetime with no offset or documented
 * timezone. The calendar day is authoritative; interpreting the clock portion
 * through `Date.parse` would make the result depend on the server's timezone.
 */
export function dayforcePostedAt(value: unknown): string | null {
  const day = text(value).match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (!day) return null;
  const year = Number(day[1]);
  const month = Number(day[2]);
  const date = Number(day[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date));
  // Date.UTC normalizes impossible dates, so require an exact round trip.
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== date) {
    return null;
  }
  return parsed.toISOString();
}

/** Dayforce's anonymous tenant feed publishes an authoritative posting day. */
async function fetchDayforce(token: string, _roles?: string[], wantText = false): Promise<RawPosting[] | null> {
  if (!/^[a-z0-9_-]+$/i.test(token)) return null;
  const body = await cachedJson<unknown>(`https://www.dayforcehcm.com/api/${encodeURIComponent(token)}/V1/JobFeeds`, {
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!Array.isArray(body)) return null;
  return (body as DayforcePosting[]).flatMap((job) => {
    const title = text(job.Title).trim();
    const applyUrl = String(job.ApplyUrl ?? job.JobDetailsUrl ?? "").trim();
    if (!title || !applyUrl) return [];
    const description = text(job.Description);
    return [
      {
        title,
        company: String(job.CompanyName ?? job.ParentCompanyName ?? token).trim(),
        location:
          [job.City, job.State, job.Country].filter(Boolean).join(", ") || (job.IsVirtualLocation ? "Remote" : ""),
        posted_at: dayforcePostedAt(job.DatePosted),
        dayResolutionOnly: true,
        apply_url: applyUrl,
        snippet: plainText(description).slice(0, 300),
        remote: job.IsVirtualLocation,
        salary: dayforcePay(job),
        text: wantText ? plainText(description) : undefined,
      },
    ];
  });
}

// Internal provenance for enrichment that happens after expandBoards returns.
// A posting may use the employer's own apply URL, which cannot be parsed back
// into the Greenhouse board that produced it. Weak keys avoid changing the
// public Job shape or retaining completed searches.
const boardForJob = new WeakMap<Job, BoardRef>();

/**
 * Greenhouse publishes `first_published` right in the board listing.
 *
 * `?content=true` returns every posting's full description in that same one
 * request — no extra round trip, just a larger body — which is what makes
 * searching by skill rather than by job title affordable.
 */
async function fetchGreenhouse(token: string, _roles?: string[], wantText = false): Promise<RawPosting[] | null> {
  // Descriptions are worth fetching for keyword matching and when this call is
  // responsible for salary enrichment. A catalog page defers salary until it
  // has ranked all pages, so downloading every description there would turn a
  // roughly 40 KB listing into roughly 2 MB for postings that are mostly
  // discarded.
  const response = await httpFetch(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs${wantText ? "?content=true" : ""}`,
    { timeoutMs: wantText ? 30_000 : 20_000, retries: 1 },
  );
  if (!response.ok) return null;
  const body = (await response.json()) as {
    jobs?: Array<{
      title?: string;
      company_name?: string;
      absolute_url?: string;
      content?: string;
      location?: { name?: string };
      first_published?: string;
      updated_at?: string;
    }>;
  };
  return (body.jobs ?? []).map((job) => {
    const description = plainText(job.content ?? "");
    return {
      title: job.title ?? "",
      company: job.company_name ?? companyFromToken(token),
      location: job.location?.name ?? "",
      // updated_at moves on every edit, so a board without first_published is undated rather than dated by its last edit.
      posted_at: job.first_published ?? null,
      apply_url: job.absolute_url ?? "",
      snippet: description.slice(0, 300),
      text: wantText ? description : undefined,
      workplace: classifyWorkplace(null, `${job.location?.name ?? ""} ${job.title ?? ""}`),
      // Read from the whole description, never the snippet: pay is stated at
      // the bottom and the snippet is the first 300 characters.
      salary: extractSalary(description) || null,
    };
  });
}

export { plainText };

/** Gem's public job board API, Greenhouse-shaped and keyless; it names no employer, so the board page's title does. */
async function fetchGem(token: string, _roles?: string[], wantText = false): Promise<RawPosting[] | null> {
  const posts = await gemBoard(token);
  if (posts === "unparseable") throw new UnparseableBoardError("gem", token);
  if (!posts) return null;
  const company = (posts.length ? await gemBoardName(token) : "") || companyFromToken(token);
  return posts.map((post) => gemPosting(post, company, wantText));
}

/** One Gem posting from its API, for verify_jobs to read what expand_boards reads; "gone" when the API no longer has it, null when it cannot say. */
export async function gemPostingFromBoard(url: string): Promise<RawPosting | "gone" | null> {
  const ref = parseGemUrl(url);
  if (!ref) return null;
  const post = await gemPost(ref.board, ref.id);
  if (post === null || post === "gone") return post;
  return gemPosting(post, (await gemBoardName(ref.board)) || companyFromToken(ref.board));
}

/**
 * Does a posting mention any of these terms, in its title or its description?
 *
 * Deliberately separate from `titleMatches`. A skill is not a job title: someone
 * searching "playwright" wants the QA automation role *and* the frontend staff
 * engineer role that uses it, and neither has the word in its title. Matching a
 * skill against titles alone finds nothing at all.
 *
 * Word boundaries, so "react" does not match "reactive" and "go" does not match
 * "going" — the failure mode that makes keyword search useless on prose.
 */
export function mentionsAny(posting: { title: string; text?: string }, terms: string[]): boolean {
  if (!terms.length) return false;
  const hay = `${posting.title} ${posting.text ?? ""}`.toLowerCase();
  return terms.some((term) => {
    const t = term.trim().toLowerCase();
    if (!t) return false;
    // A multi-word skill ("test automation") is matched as a phrase.
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // `+` and `#` count as word characters so "c" does not match "c++" and the
    // reverse works too. A full stop deliberately does not: it ends sentences
    // far more often than it appears inside a name, and treating it as one made
    // "Playwright." at the end of a line fail to match.
    return new RegExp(`(^|[^a-z0-9+#])${escaped}(?![a-z0-9+#])`, "i").test(hay);
  });
}

/**
 * Lever hands over the whole posting in the list call, so keyword matching here
 * costs nothing extra — the text was already being fetched and thrown away
 * after 300 characters.
 *
 * `lists` carries the requirements and stack, which is exactly where a skill is
 * named, so it is folded in rather than left out with the prose.
 */
async function fetchLever(
  token: string,
  _roles?: string[],
  wantText = false,
  region?: BoardRef["region"],
): Promise<RawPosting[] | null> {
  const read = (api: string) =>
    httpFetch(`https://${api}/v0/postings/${encodeURIComponent(token)}?mode=json`, { timeoutMs: 20_000, retries: 1 });
  // A board known to be on the EU instance is read there alone; any other tries the global API, then the EU one, whatever the global one answered.
  let response = await read(region === "eu" ? "api.eu.lever.co" : "api.lever.co");
  if (!response.ok && !region) response = await read("api.eu.lever.co");
  if (!response.ok) return null;
  const body = (await response.json()) as Array<{
    text?: string;
    createdAt?: number;
    hostedUrl?: string;
    applyUrl?: string;
    descriptionPlain?: string;
    additionalPlain?: string;
    workplaceType?: string;
    lists?: Array<{ text?: string; content?: string }>;
    categories?: { location?: string };
  }>;
  if (!Array.isArray(body)) return [];
  return body.map((posting) => ({
    title: posting.text ?? "",
    company: companyFromToken(token),
    location: posting.categories?.location ?? "",
    ...postedDate(posting.createdAt),
    apply_url: posting.hostedUrl ?? posting.applyUrl ?? "",
    snippet: (posting.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    // The snippet is the first 300 characters and pay is stated at the end, so
    // reading the snippet for it found nothing — while the whole description
    // sat right here in the same response, already paid for.
    salary:
      extractSalary([posting.descriptionPlain ?? "", posting.additionalPlain ?? ""].join(" ").replace(/\s+/g, " ")) ||
      null,
    text: wantText
      ? plainText(
          [
            posting.descriptionPlain ?? "",
            ...(posting.lists ?? []).map((l) => `${l.text ?? ""} ${l.content ?? ""}`),
            posting.additionalPlain ?? "",
          ].join(" "),
        )
      : undefined,
    remote: /remote/i.test(`${posting.workplaceType ?? ""} ${posting.categories?.location ?? ""}`),
    workplace: classifyWorkplace(posting.workplaceType, posting.categories?.location),
  }));
}

/** Ashby also returns descriptionPlain in the board listing — no extra call. */
async function fetchAshby(token: string, _roles?: string[], wantText = false): Promise<RawPosting[] | null> {
  const response = await httpFetch(
    // includeCompensation costs nothing — same request, one query parameter —
    // and Ashby states pay in a `compensation` object rather than in the
    // description, so without it every Ashby posting arrived with no pay and
    // the salary pass had to re-fetch this very board once per job.
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`,
    { timeoutMs: 20_000, retries: 1 },
  );
  if (!response.ok) return null;
  const body = (await response.json()) as {
    jobs?: Array<{
      title?: string;
      location?: string;
      publishedAt?: string;
      isListed?: boolean;
      isRemote?: boolean;
      jobUrl?: string;
      applyUrl?: string;
      descriptionPlain?: string;
      workplaceType?: string;
      compensation?: { scrapeableCompensationSalarySummary?: string; compensationTierSummary?: string };
    }>;
  };
  return (
    (body.jobs ?? [])
      // A board only lists what is open, so isListed:false is already closed.
      .filter((job) => job.isListed !== false)
      .map((job) => ({
        title: (job.title ?? "").trim(),
        company: companyFromToken(token),
        location: job.location ?? "",
        // A bare day is kept as a day, so it can never pass a window shorter than one.
        ...postedDate(job.publishedAt),
        apply_url: job.jobUrl ?? job.applyUrl ?? "",
        snippet: (job.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
        text: wantText ? plainText(job.descriptionPlain ?? "") : undefined,
        remote: Boolean(job.isRemote),
        workplace: classifyWorkplace(job.workplaceType, job.location),
        // Ashby states pay in `compensation`, so it arrives with the board rather
        // than costing a request per posting.
        salary: ashbyPay(job),
      }))
  );
}

/**
 * SmartRecruiters publishes `remote` and `hybrid` as booleans on the location.
 *
 * A set flag is believed. An unset one is not: BlueAlly's Network Automation
 * Engineer has both false and a city of "Remote, REMOTE, us", which is an
 * employer typing the arrangement into the address and never touching the
 * checkbox. The card then said "Remote" beside the company and carried no
 * remote badge, because the words and the flags were read by different code.
 * A word someone typed beats a flag they left alone.
 */
export function smartRecruitersWorkplace(
  location: { remote?: boolean; hybrid?: boolean; city?: string; region?: string; country?: string } | undefined,
): Workplace | null {
  if (!location) return null;
  // Checked first: a posting flagged both is one you attend some of the time.
  if (location.hybrid === true) return "hybrid";
  if (location.remote === true) return "remote";
  const said = classifyWorkplace(null, [location.city, location.region].filter(Boolean).join(" "));
  if (said) return said;
  // Both stated and both false, with nothing in the address to contradict them.
  return location.remote === false || location.hybrid === false ? "onsite" : null;
}

/** One SmartRecruiters posting as its board API lists it. */
interface SmartRecruitersRow {
  id?: string;
  name?: string;
  releasedDate?: string;
  company?: { name?: string };
  location?: { city?: string; region?: string; country?: string; remote?: boolean; hybrid?: boolean };
}

/** Pages read from one SmartRecruiters board before the read is called partial: 50 pages of 100 is 5,000 postings. */
const SMARTRECRUITERS_MAX_PAGES = 50;

/** SmartRecruiters is the largest ATS by job count, and its board API is public; it serves 100 postings a page from `offset`. */
async function fetchSmartRecruiters(token: string): Promise<RawPosting[] | null> {
  const read = await readPages<SmartRecruitersRow>(
    SMARTRECRUITERS_MAX_PAGES,
    async (offset) => {
      const response = await httpFetch(
        `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100${offset ? `&offset=${offset}` : ""}`,
        { timeoutMs: 20_000, retries: 1 },
      );
      if (!response.ok) return response.status;
      const body = (await response.json()) as { content?: SmartRecruitersRow[]; totalFound?: number };
      return { rows: body.content ?? [], total: Number(body.totalFound) || 0 };
    },
    (job) => job.id,
  );
  if (!read) return null;
  const postings = read.rows.map((job) => ({
    title: job.name ?? "",
    company: job.company?.name ?? companyFromToken(token),
    location: [job.location?.city, job.location?.region, job.location?.country].filter(Boolean).join(", "),
    posted_at: job.releasedDate ?? null,
    apply_url: job.id ? `https://jobs.smartrecruiters.com/${encodeURIComponent(token)}/${job.id}` : "",
    snippet: "",
    // One decision, so the badge and the location line cannot disagree.
    remote: smartRecruitersWorkplace(job.location) === "remote",
    workplace: smartRecruitersWorkplace(job.location),
  }));
  return pagedPostings(read, postings, "SmartRecruiters");
}

/** Breezy is the one board API that states pay as a field rather than prose. */
async function fetchBreezy(token: string): Promise<RawPosting[] | null> {
  const response = await httpFetch(`https://${encodeURIComponent(token)}.breezy.hr/json`, {
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;
  const body = (await response.json()) as Array<{
    name?: string;
    url?: string;
    published_date?: string;
    salary?: unknown;
    location?:
      | {
          name?: string;
          is_remote?: boolean;
          remote_details?: { value?: string };
          city?: string;
          country?: { name?: string };
        }
      | string;
    company?: { name?: string };
  }>;
  if (!Array.isArray(body)) return [];

  return body.map((job) => {
    const loc = job.location;
    const locationText =
      typeof loc === "string" ? loc : [loc?.name, loc?.city, loc?.country?.name].filter(Boolean).join(", ");
    return {
      title: job.name ?? "",
      company: job.company?.name ?? companyFromToken(token),
      location: locationText,
      // published_date moves each time the employer republishes, so it only bounds the age; the posting's page states when it first went up.
      posted_at: null,
      republished_at: isoDate(job.published_date),
      dayResolutionOnly: true,
      apply_url: job.url ?? "",
      snippet: "",
      // is_remote is true for hybrid jobs too; only remote_details tells the two apart.
      workplace: typeof loc === "object" ? classifyWorkplace(loc?.remote_details?.value) : null,
      remote: typeof loc === "object" ? Boolean(loc?.is_remote) : /remote/i.test(locationText),
      salary: typeof job.salary === "string" && job.salary.trim() ? job.salary.trim() : null,
    };
  });
}

/** An emergency ceiling for a board whose paging never ends, not a budget; the largest of 1,208 boards surveyed on 2026-12-23 held 18,414 (CVS Health) and the 99.9th percentile 6,357. */
const workdayMaxPages = () => {
  const raw = Number(process.env.BJS_WORKDAY_MAX_POSTINGS);
  return Math.max(1, Math.ceil((Number.isFinite(raw) && raw > 0 ? raw : 50_000) / 20));
};
/** Some Workday boards report exactly this many and answer every later offset with their first page again, so the total is the listing's limit rather than the board's size. */
const WORKDAY_LISTING_LIMIT = 2_000;

/** Whether the current board read's caller retries throttled boards itself, as a sweep does through onThrottled. */
const callerRetriesThrottled = new AsyncLocalStorage<boolean>();

/** Times one Workday board waits out a refusal before the read is called partial. */
const WORKDAY_THROTTLE_RETRIES = 3;
/** How long a refused Workday board is left before its next page: some tenants refuse after about ten quick pages and answer again 30 to 60 seconds later. */
const workdayThrottleWaitMs = () => {
  const raw = Number(process.env.BJS_WORKDAY_THROTTLE_WAIT_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 45_000;
};

/** Workday, whose token is "<tenant>.<wdN>/<site>" and whose dates are day-resolution prose, so never high confidence. */
async function fetchWorkday(token: string): Promise<RawPosting[] | null> {
  const [host, site] = token.split("/");
  const tenant = host?.split(".")[0];
  if (!host || !site || !tenant) return [];

  const base = `https://${host}.myworkdayjobs.com`;
  // Workday answers a page size above 20 with HTTP 400, so the board is paged; its order is not reliably newest first, so the whole board is read rather than its first pages.
  type WorkdayPosting = { title?: string; externalPath?: string; locationsText?: string; postedOn?: string };
  let waits = 0;
  let stated = false;
  const request = (offset: number) =>
    httpFetch(`${base}/wday/cxs/${tenant}/${site}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ limit: 20, offset, searchText: "" }),
      publicOnly: true,
      timeoutMs: 25_000,
      retries: 1,
    });
  const paged = await readPages<WorkdayPosting>(
    workdayMaxPages(),
    async (offset) => {
      let response: Response;
      for (;;) {
        try {
          response = await request(offset);
          break;
        } catch (error) {
          // A refusal partway through is waited out and the same page asked again; the first page, a spent allowance or the run's deadline ends the read with what it has.
          // A sweep comes back for refused boards itself, so only a direct read waits, and a sweep's slot is never held.
          const waitHere = !callerRetriesThrottled.getStore();
          if (!offset || !waitHere || !(error instanceof RateLimitedError) || waits >= WORKDAY_THROTTLE_RETRIES)
            throw error;
          waits++;
          try {
            await delay(workdayThrottleWaitMs(), undefined, { signal: currentDeadline() });
          } catch {
            throw error;
          }
        }
      }
      if (!response.ok) return response.status;
      const page = (await response.json()) as { total?: number; jobPostings?: WorkdayPosting[] };
      const rows = page.jobPostings ?? [];
      // Only the first page reliably states the total and readPages keeps the largest; a board whose first page states none counts one past each full page, so it reads on until a short page.
      if (!offset) stated = (page.total ?? 0) > 0;
      if (stated) return { rows, total: page.total ?? 0 };
      return { rows, total: offset + rows.length + (rows.length === 20 ? 1 : 0), complete: rows.length < 20 };
    },
    (job) => job.externalPath || undefined,
  );
  if (!paged) return null;
  const collected = paged.rows;

  const read = collected.map((job) => ({
    title: job.title ?? "",
    // Every other platform routes its token through companyFromToken; these
    // two used the raw tenant, so a Workday board came back as "adient" and a
    // UKG one as "ecolab" while the rest of the report read "Adient".
    company: companyFromToken(tenant),
    location: job.locationsText ?? "",
    posted_at: parseWorkdayPostedOn(job.postedOn),
    republished_at: workdayAgeFloor(job.postedOn),
    apply_url: job.externalPath ? `${base}/en-US/${site}${job.externalPath}` : "",
    snippet: "",
    remote: /remote/i.test(job.locationsText ?? ""),
    dayResolutionOnly: true,
  }));
  if (!paged.stoppedBy && paged.total === WORKDAY_LISTING_LIMIT) {
    return partialRead(
      read,
      `Workday lists at most 2,000 postings for this board, so it may hold more than the ${read.length} read`,
    );
  }
  return pagedPostings(paged, read, "Workday");
}

/** Rippling's board carries no dates, but each posting page states createdOn. */
export function parseRipplingCreatedOn(html: string): string | null {
  const match = html.match(/createdOn["'\s:]+["']?(\d{4}-\d{2}-\d{2}T[\d:.]+(?:[+-]\d{2}:?\d{2}|Z)?)/i);
  if (!match) return null;
  const stamp = Date.parse(match[1]);
  return Number.isNaN(stamp) ? null : new Date(stamp).toISOString();
}

/**
 * Rippling. The board listing has no timestamps, so each posting page is
 * fetched for its `createdOn` — one request per job rather than per board.
 * Capped, because a large board would otherwise cost hundreds of requests.
 */
async function fetchRippling(
  token: string,
  roles?: string[],
  _wantText?: boolean,
  keywords?: string[],
  asked?: string[],
): Promise<RawPosting[] | null> {
  const response = await httpFetch(
    `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(token)}/jobs`,
    { timeoutMs: 20_000, retries: 1 },
  );
  if (!response.ok) return null;

  const body = (await response.json()) as Array<{
    uuid?: string;
    name?: string;
    url?: string;
    workLocation?: { label?: string };
  }>;
  if (!Array.isArray(body)) return [];

  // Every listing is kept; only the detail budget is bounded, and it is spent first on listings the search accepts, by title or by keyword, as the filter does.
  const listed = body.filter((job) => job.url && job.name);
  const wanted = wantedListings(listed, (job) => job.name!, roles, keywords, asked);
  const toDate = wanted.slice(0, MAX_RIPPLING_DATE_LOOKUPS);
  const dates = await datesFromDetailPages(toDate, (job) => job.url!, parseRipplingCreatedOn);
  const dateOf = new Map(toDate.map((job, index) => [job, dates[index]!]));

  return listed.map((job) => {
    const looked = dateOf.get(job);
    return {
      title: job.name ?? "",
      company: companyFromToken(token),
      location: job.workLocation?.label ?? "",
      posted_at: looked?.date ?? null,
      ...(looked?.refused ? { date_refused: true } : {}),
      ...(looked ? {} : { date_skipped: true }),
      apply_url: job.url ?? "",
      snippet: "",
      remote: /remote/i.test(job.workLocation?.label ?? ""),
    };
  });
}

/**
 * Paylocity. Its listing page has no API, but it embeds the whole board as JSON
 * with a real `PublishedDate` per job — found by looking through the HTML for a
 * year and seeing which field it belonged to.
 */
export function parsePaylocityJobs(html: string): Array<Record<string, unknown>> {
  const match = html.match(/"Jobs":(\[.*?\}\])\s*[,}]/s);
  if (!match) return [];
  try {
    return records(JSON.parse(match[1]));
  } catch {
    return [];
  }
}

/**
 * The employer named in a Paylocity posting's title tag, which reads
 * "Classlink Inc - Quality Engineer (IC2)". The job title is stripped from the
 * end rather than the string split on the first dash, because employers put
 * dashes in their own names.
 */
export function paylocityEmployer(html: string, title: string): string {
  const heading = decodeEntities(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!heading) return "";
  const suffix = ` - ${title.replace(/\s+/g, " ").trim()}`;
  const name = heading.toLowerCase().endsWith(suffix.toLowerCase())
    ? heading.slice(0, heading.length - suffix.length)
    : (heading.split(" - ")[0] ?? "");
  // Many tenants title the page "<Employer> Career Page - <title>", and the page's name is not the employer's.
  const cleaned = name
    .replace(/[-–—\s]+$/, "")
    .replace(/\s+(?:career|careers|job|jobs)\s+(?:page|portal|site)$/i, "")
    .trim();
  // A title that is only the job title tells us nothing about the employer.
  return cleaned && cleaned.toLowerCase() !== title.trim().toLowerCase() ? cleaned : "";
}

async function fetchPaylocity(token: string): Promise<RawPosting[] | null> {
  // The company id is a UUID; the slug in the URL is ignored by Paylocity.
  const url = `https://recruiting.paylocity.com/recruiting/jobs/All/${encodeURIComponent(token)}/x/Available-Positions`;
  const response = await httpFetch(url, {
    headers: { accept: "text/html" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  const html = (await response.text()).slice(0, 500_000);
  // Paylocity answers 200 with a generic landing page when the token is not a
  // company id, so an empty parse means "wrong token", not "no jobs". Returning
  // [] there reported the board as reachable and empty, which reads as a company
  // that is not hiring. The id is a UUID: a readable company slug will not do.
  if (!/JobId|jobDetails|Available-Positions/i.test(html)) return null;
  // The board's own title names the employer ("Acumen &amp; DCI Career Page - Job Opportunities"); the token is a UUID that names nobody.
  const employer = paylocityEmployer(html, "Job Opportunities");

  return parsePaylocityJobs(html).map((job) => {
    const place = rec(job.JobLocation);
    // LocationName is the employer's internal label, such as "Rochester New York Location".
    const location =
      [text(place.City), text(place.State), text(place.Country)].filter(Boolean).join(", ") || text(job.LocationName);
    // Paylocity flags hybrid work as remote too; type 1 is what its page labels "Hybrid Remote" and type 2 "Fully Remote".
    const workplace = job.IsRemote === true ? (job.IndeedRemoteType === 1 ? "hybrid" : "remote") : undefined;
    return {
      title: text(job.JobTitle),
      company: employer || companyFromToken(token),
      location,
      ...postedDate(text(job.PublishedDate)),
      apply_url: job.JobId ? `https://recruiting.paylocity.com/recruiting/jobs/Details/${text(job.JobId)}` : "",
      snippet: text(job.Description)
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300),
      // Paylocity states this outright on about two postings in five, in
      // IsRemote and IndeedRemoteType. Its own answer beats reading the
      // location text, which names a city even for remote work.
      remote:
        typeof job.IsRemote === "boolean"
          ? job.IsRemote && workplace !== "hybrid"
          : /remote|work from home/i.test(`${text(job.IndeedRemoteType)} ${text(job.LocationName)}`),
      ...(workplace ? { workplace } : {}),
    };
  });
}

/** join.com is a Next.js app that ships its job list inside __NEXT_DATA__. */
export function parseNextData(html: string): JsonRecord | null {
  const match = html.match(/__NEXT_DATA__[^>]*>(\{[\s\S]*?\})<\/script>/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[1]);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A JOIN listing page's jobs and page count, from the island payload it serves now or the __NEXT_DATA__ it served before; null when neither is there. */
export function parseJoinListing(html: string): { items: JsonRecord[]; pageCount: number } | null {
  const island = html.match(/<script[^>]*id="island-page-data"[^>]*>([\s\S]*?)<\/script>/);
  let jobs: JsonRecord | null = null;
  if (island) {
    try {
      const parsed: unknown = JSON.parse(island[1]!);
      const found = rec(rec(parsed).pageData).jobs;
      if (isRecord(found)) jobs = found;
    } catch {
      // Malformed island payload: fall through to the older markup.
    }
  }
  if (!jobs) {
    const found = rec(rec(rec(parseNextData(html)?.props).pageProps).initialState).jobs;
    if (isRecord(found)) jobs = found;
  }
  // A listing object with no item array is markup we do not understand, not an empty board.
  if (!jobs || !Array.isArray(jobs.items)) return null;
  return { items: records(jobs.items), pageCount: Number(rec(jobs.pagination).pageCount ?? 1) || 1 };
}

/** A JOIN posting page's own date, from its JobPosting markup or the job object in its island payload; never a loose match, which could read the company's creation date. */
export function parseJoinPostedAt(html: string, url?: string): string | null {
  const toIso = (value: unknown) => {
    const stamp = typeof value === "string" ? Date.parse(value) : Number.NaN;
    return Number.isNaN(stamp) ? null : new Date(stamp).toISOString();
  };
  const fromLd = toIso(parseJobPostingJsonLd(html, url ? [url] : [])?.datePosted);
  if (fromLd) return fromLd;
  const island = html.match(/<script[^>]*id="island-page-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!island) return null;
  try {
    const job = rec(rec(rec(JSON.parse(island[1]!)).pageData).job);
    return toIso(job.createdAt) ?? toIso(job.datePosted);
  } catch {
    return null;
  }
}

/** JOIN's stated pay range, formatted without inventing a currency or a period it does not state. */
export function joinPay(job: JsonRecord): string | null {
  const amount = (value: unknown) => {
    const n = typeof value === "number" ? value : Number(rec(value).amount ?? Number.NaN);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const [from, to] = [amount(job.salaryAmountFrom), amount(job.salaryAmountTo)];
  if (from === null && to === null) return null;
  const format = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const range = from !== null && to !== null && from !== to ? `${format(from)} – ${format(to)}` : format((from ?? to)!);
  const currency = text(job.salaryCurrency);
  const period = text(job.salaryFrequency).toLowerCase();
  return [currency, range, period ? `per ${period.replace(/^per_?/, "").replace(/ly$/, "")}` : ""]
    .filter(Boolean)
    .join(" ");
}

/** The listings a search accepts, by title or by keyword as the filter does, so a bounded detail budget is spent on those; every listing when nothing is asked for. */
function wantedListings<T>(
  listed: T[],
  nameOf: (item: T) => string,
  roles?: string[],
  keywords?: string[],
  asked?: string[],
): T[] {
  const terms = (keywords ?? []).map((k) => k.toLowerCase());
  if (!roles?.length && !terms.length) return listed;
  const wanted = listed.filter((item) => {
    const name = nameOf(item);
    return (roles?.length ? titleMatches(name, roles) : false) || terms.some((k) => name.toLowerCase().includes(k));
  });
  return coreFirst(wanted, nameOf, roles, terms, asked);
}

/** A title's words in the matcher's spelling, so "Sr. QA Engineer" reads as containing "QA Engineer". */
const spelledWords = (text: string) =>
  normalizeTitle(text, true)
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean);

/** Whether a title holds a role's words in order and side by side, as written, so "QA Engineering Manager" does not hold "QA Engineer". */
function holdsLiterally(titleWords: string[], role: string): boolean {
  const wanted = spelledWords(role);
  if (!wanted.length) return false;
  for (let at = 0; at + wanted.length <= titleWords.length; at++)
    if (wanted.every((word, i) => titleWords[at + i] === word || titleWords[at + i] === `${word}s`)) return true;
  return false;
}

/** How close a title is to the search, lower first: the caller's own titles as written, anything else they match, queried titles, titles only widening added, then none; never dependent on role order. */
export function titleTier(name: string, roles: string[], written: string[], core: string[]): number {
  if (written.length) {
    const words = spelledWords(name);
    if (written.some((role) => holdsLiterally(words, role))) return 1;
    if (titleMatches(name, written)) return 2;
  }
  if (titleMatches(name, core)) return 3;
  return titleMatches(name, roles) ? 5 : 6;
}

/** Listings ranked for a detail cap by title tier and otherwise in board order, a keyword hit first within its tier and a keyword-only title after the queried titles, so a keyword never outranks a title the caller wrote. */
function coreFirst<T>(
  items: T[],
  nameOf: (item: T) => string,
  roles?: string[],
  terms: string[] = [],
  asked: string[] = [],
): T[] {
  if (!roles?.length) return items;
  const written = asked.map((role) => role.trim()).filter(Boolean);
  const core = queryRoles(roles, written);
  const rank = (item: T) => {
    const name = nameOf(item);
    const tier = titleTier(name, roles, written, core);
    const keyword = terms.some((k) => name.toLowerCase().includes(k));
    return keyword && tier === 6 ? 8 : tier * 2 - (keyword ? 1 : 0);
  };
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((x, y) => x.rank - y.rank || x.index - y.index)
    .map(({ item }) => item);
}

async function fetchJoin(
  token: string,
  roles?: string[],
  _wantText?: boolean,
  keywords?: string[],
  asked?: string[],
): Promise<RawPosting[] | null> {
  // join.com serves five jobs a page and states the page count, so follow it; a single page would silently miss four fifths of a busy board.
  const items: JsonRecord[] = [];
  let pageCount = 1;
  let shortRead: string | null = null;

  const seenIds = new Set<string>();
  for (let page = 1; page <= Math.min(pageCount, MAX_JOIN_PAGES); page++) {
    const url = `https://join.com/companies/${encodeURIComponent(token)}${page === 1 ? "" : `?page=${page}`}`;
    let status: number;
    let listing: ReturnType<typeof parseJoinListing> = null;
    try {
      // Fetching, reading and parsing are guarded together: a body that fails mid-stream is as much a failed page as a 503.
      const response = await httpFetch(url, { headers: { accept: "text/html" }, timeoutMs: 20_000, retries: 1 });
      status = response.status;
      if (response.ok) listing = parseJoinListing((await response.text()).slice(0, 600_000));
    } catch (error) {
      // A later page that failed leaves the earlier pages standing; the caller's own cancellation still ends the read.
      if (page === 1 || currentDeadline()?.aborted) throw error;
      shortRead = `page ${page} of ${pageCount} could not be read (${error instanceof Error ? error.message : String(error)})`;
      break;
    }
    if (status < 200 || status >= 300) {
      if (page === 1) return null;
      shortRead = `page ${page} of ${pageCount} answered HTTP ${status}`;
      break;
    }
    // The first page decides what the board is; a later page that fails to parse ends the paging, and the board is reported as partly read.
    if (!listing) {
      if (page === 1) throw new UnparseableBoardError("join", token);
      shortRead = `page ${page} of ${pageCount} was in a format this version cannot read`;
      break;
    }
    if (!listing.items.length) {
      // A page the first one promised that comes back empty is a gap in the read, or a board that changed while it was read; either way not a complete read.
      if (page > 1) shortRead = `page ${page} of ${pageCount} came back empty`;
      break;
    }
    const ids = listing.items.map((job) => text(job.idParam)).filter(Boolean);
    // A page that only repeats postings already read is the server ignoring the page number, so the pages after the first were never really read.
    if (page > 1 && ids.length && ids.every((id) => seenIds.has(id))) {
      shortRead = `page ${page} of ${pageCount} repeated postings from an earlier page`;
      break;
    }
    for (const id of ids) seenIds.add(id);
    items.push(...listing.items);
    pageCount = listing.pageCount;
  }
  if (!shortRead && pageCount > MAX_JOIN_PAGES) {
    shortRead = `reading stopped at the ${MAX_JOIN_PAGES}-page limit of ${pageCount} pages`;
  }

  const urlOfJob = (job: JsonRecord) => `https://join.com/companies/${token}/${text(job.idParam)}`;
  const listed = items.filter((job) => text(job.idParam) && text(job.title));
  // The current listing carries no dates, so each posting's own page is read for one, within the same cap as other detail-dated readers.
  const wanted = wantedListings(listed, (job) => text(job.title), roles, keywords, asked).filter((job) =>
    Number.isNaN(Date.parse(text(job.createdAt))),
  );
  const undated = wanted.slice(0, MAX_RIPPLING_DATE_LOOKUPS);
  if (wanted.length > undated.length) {
    const why = `only ${undated.length} of ${wanted.length} postings could be dated within the date lookup limit`;
    shortRead = shortRead ? `${shortRead}; ${why}` : why;
  }
  const looked = await datesFromDetailPages(undated, urlOfJob, parseJoinPostedAt);
  const detailDates = new Map(undated.map((job, i) => [job, looked[i]!]));

  const postings = listed.map((job): RawPosting => {
    const city = text(rec(job.city).cityName);
    const country = text(rec(job.city).countryName) || text(rec(job.country).iso3166);
    const location = [city, country].filter(Boolean).join(", ");
    const looked = detailDates.get(job);
    // Validated per posting, so one malformed stamp costs that posting its date rather than the whole board.
    const stamp = job.createdAt ? Date.parse(text(job.createdAt)) : Number.NaN;
    const posted = Number.isNaN(stamp) ? (looked?.date ?? null) : new Date(stamp).toISOString();
    // workplaceType is the current field and remoteType the one boards still carry; either stating REMOTE is enough.
    const arrangement = text(job.workplaceType) || text(job.remoteType);
    const remote = [job.workplaceType, job.remoteType].some((v) => text(v).toUpperCase() === "REMOTE");
    return {
      title: text(job.title),
      company: companyFromToken(token),
      location,
      posted_at: posted,
      ...(looked?.refused ? { date_refused: true } : {}),
      ...(Number.isNaN(stamp) && !looked ? { date_skipped: true } : {}),
      apply_url: urlOfJob(job),
      snippet: "",
      remote,
      workplace: classifyWorkplace(remote ? "REMOTE" : arrangement, location),
      salary: joinPay(job),
    };
  });
  return shortRead ? partialRead(postings, shortRead) : postings;
}

interface UltiproOpportunity {
  Id?: string;
  Title?: string;
  PostedDate?: string;
  BriefDescription?: string;
  Locations?: unknown;
  JobLocationType?: string;
}

/** Pages read from one UltiPro board before the read is called partial: 50 pages of 100 is 5,000 postings. */
const ULTIPRO_MAX_PAGES = 50;

/** UltiPro/UKG: the token is "<tenant>/<boardId>", and its board view takes a POST and answers 100 opportunities a page with PostedDate and a total. */
async function fetchUltipro(token: string): Promise<RawPosting[] | null> {
  const [tenant, boardId] = token.split("/");
  if (!tenant || !boardId) return [];

  // Each board lives on one of two hosts and answers 404 on the other, so the older host is tried when the newer one has no such board.
  for (const host of ["recruiting2.ultipro.com", "recruiting.ultipro.com"]) {
    const base = `https://${host}/${encodeURIComponent(tenant)}/JobBoard/${encodeURIComponent(boardId)}`;
    let missing = false;
    const read = await readPages<UltiproOpportunity>(
      ULTIPRO_MAX_PAGES,
      async (offset) => {
        const response = await httpFetch(`${base}/JobBoardView/LoadSearchResults`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            opportunitySearch: { Top: 100, Skip: offset, QueryString: "", OrderBy: [{ Value: "postedDateDesc" }] },
          }),
          timeoutMs: 25_000,
          retries: 1,
        });
        if (!response.ok) {
          missing = !offset && response.status === 404;
          return response.status;
        }
        const body = (await response.json()) as { opportunities?: UltiproOpportunity[]; totalCount?: number };
        return { rows: body.opportunities ?? [], total: Number(body.totalCount) || 0 };
      },
      (job) => job.Id,
    );
    if (!read) {
      if (missing) continue;
      return null;
    }
    const postings = read.rows.map((job) => {
      const location = ultiproLocation(job.Locations);
      return {
        title: job.Title ?? "",
        company: companyFromToken(tenant),
        location,
        ...postedDate(job.PostedDate),
        apply_url: job.Id ? `${base}/OpportunityDetail?opportunityId=${job.Id}` : "",
        snippet: (job.BriefDescription ?? "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 300),
        remote: /remote/i.test(`${job.JobLocationType ?? ""} ${location}`),
      };
    });
    return pagedPostings(read, postings, "UltiPro");
  }
  return null;
}

/** Personio publishes an XML feed per board, with createdAt on each position. */
export function parsePersonioXml(xml: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const block of xml.matchAll(/<position>([\s\S]*?)<\/position>/g)) {
    const field = (name: string) =>
      block[1].match(new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`))?.[1]?.trim() ?? "";
    out.push({
      id: field("id"),
      name: field("name"),
      createdAt: field("createdAt"),
      office: field("office"),
      schedule: field("schedule"),
      // The description is markup inside the XML, so "&amp;" in it is an entity to decode, not text to show.
      description: plainText(field("jobDescription")),
    });
  }
  return out;
}

async function fetchPersonio(token: string): Promise<RawPosting[] | null> {
  const response = await httpFetch(`https://${encodeURIComponent(token)}.jobs.personio.de/xml`, {
    headers: { accept: "application/xml,text/xml" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  return parsePersonioXml((await response.text()).slice(0, 800_000)).map((job) => ({
    // The feed escapes "&" inside its markup, so "R&amp;D Engineer" is decoded once here.
    title: decodeEntities(job.name),
    company: companyFromToken(token),
    location: job.office,
    ...postedDate(job.createdAt),
    apply_url: job.id ? `https://${token}.jobs.personio.de/job/${job.id}` : "",
    snippet: job.description.slice(0, 300),
    remote: /remote/i.test(`${job.office} ${job.name}`),
  }));
}

/** Jobvite states datePosted in JSON-LD on each posting, so pages are fetched: every listed link is kept, and the page budget goes first to the ones whose listed title the search wants. */
async function fetchJobvite(
  token: string,
  roles?: string[],
  _wantText?: boolean,
  keywords?: string[],
  asked?: string[],
): Promise<RawPosting[] | null> {
  const response = await httpFetch(`https://jobs.jobvite.com/${encodeURIComponent(token)}`, {
    headers: { accept: "text/html" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  const html = (await response.text()).slice(0, 500_000);
  const named = new Map<string, string>();
  for (const match of html.matchAll(/<a\b[^>]*href="([^"]*\/job\/[A-Za-z0-9]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = match[1]!.startsWith("http") ? match[1]! : `https://jobs.jobvite.com${match[1]}`;
    const title = decodeEntities(match[2]!.replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (!named.has(url) || (!named.get(url) && title)) named.set(url, title);
  }
  for (const match of html.matchAll(/href="([^"]*\/job\/[A-Za-z0-9]+)"/g)) {
    const url = match[1]!.startsWith("http") ? match[1]! : `https://jobs.jobvite.com${match[1]}`;
    if (!named.has(url)) named.set(url, "");
  }
  const listed = [...named].map(([url, title]) => ({ url, title }));
  // A link listed without a title cannot be judged by its name, so it is read whenever there is budget left.
  const wanted = [
    ...wantedListings(
      listed.filter((l) => l.title),
      (l) => l.title,
      roles,
      keywords,
      asked,
    ),
    ...listed.filter((l) => !l.title),
  ];
  const toRead = new Set(wanted.slice(0, MAX_RIPPLING_DATE_LOOKUPS));

  const read = await mapLimit([...toRead], 4, async ({ url, title: listedTitle }): Promise<RawPosting | null> => {
    try {
      const page = await httpFetch(url, { timeoutMs: 15_000, retries: 0 });
      // A posting whose own page is gone is closed, whatever the board listing still says.
      if (page.status === 404 || page.status === 410) return null;
      const body = page.ok ? await page.text() : "";
      // The record for this posting, chosen as verify_jobs chooses it, so a page that also carries another job's markup never lends this one its title or date.
      const ld = parseJobPostingJsonLd(body, [url, page.url].filter(Boolean), listedTitle || undefined);
      const title = (typeof ld?.title === "string" && ld.title.trim()) || listedTitle;
      const location = locationText(ld?.jobLocation);
      return {
        title,
        company: companyFromToken(token),
        location,
        ...postedDate(ld?.datePosted),
        apply_url: url,
        snippet: "",
        remote: /remote/i.test(`${location} ${title}`),
      } satisfies RawPosting;
    } catch {
      return {
        title: listedTitle,
        company: token,
        location: "",
        posted_at: null,
        apply_url: url,
        snippet: "",
      } satisfies RawPosting;
    }
  });
  const unread = listed.filter((l) => !toRead.has(l));
  const postings: RawPosting[] = [
    ...read.filter((posting) => posting !== null),
    ...unread.map((l) => ({
      title: l.title,
      company: companyFromToken(token),
      location: "",
      posted_at: null,
      date_skipped: true,
      apply_url: l.url,
      snippet: "",
      remote: /remote/i.test(l.title),
    })),
  ];
  // Links listed with no title and never opened cannot be matched to the search, so the board is reported as read in part.
  const blind = unread.filter((l) => !l.title).length;
  return blind
    ? partialRead(postings, `${blind} of ${listed.length} Jobvite postings were listed without a title and not opened`)
    : postings;
}

/** ADP. The token is the `cid` UUID its career pages carry; the public career-centre API the page itself calls returns each requisition with its postDate. */
async function fetchAdp(token: string): Promise<RawPosting[] | null> {
  const read = await readPages<AdpRequisition>(
    ADP_MAX_PAGES,
    async (offset) => {
      // ADP serves at most 20 rows a page; $skip is the 1-based position of the first one.
      const response = await httpFetch(
        `${ADP_API}/job-requisitions?cid=${encodeURIComponent(token)}&$top=100${offset ? `&$skip=${offset + 1}` : ""}`,
        { headers: { accept: "application/json" }, timeoutMs: 25_000, retries: 1 },
      );
      if (!response.ok) return response.status;
      const body = (await response.json()) as { jobRequisitions?: AdpRequisition[]; meta?: { totalNumber?: number } };
      return { rows: body.jobRequisitions ?? [], total: Number(body.meta?.totalNumber) || 0 };
    },
    (job) => job.itemID,
  );
  if (!read) return null;
  return pagedPostings(
    read,
    read.rows.map((job) => adpPosting(job, token)),
    "ADP",
  );
}

/** Pages read from one ADP board before the read is called partial: 50 pages of 20 is 1,000 postings. */
const ADP_MAX_PAGES = 50;

/** ADP's public career-centre API, which the career page itself calls for its list and for each requisition. */
export const ADP_API = "https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1";

/** One ADP requisition as the list and detail endpoints both return it. */
export interface AdpRequisition {
  itemID?: string;
  requisitionTitle?: string;
  postDate?: string;
  requisitionDescription?: string;
  requisitionLocations?: Array<{
    nameCode?: { shortName?: string };
    address?: { cityName?: string; countrySubdivisionLevel1?: { codeValue?: string } };
  }>;
  payGradeRange?: {
    minimumRate?: { amountValue?: number; currencyCode?: string };
    maximumRate?: { amountValue?: number; currencyCode?: string };
  };
}

/** ADP's postDate names no timezone, so only its day is kept: read as a time, the same posting moved by hours with the reader's own clock. */
function adpPosted(value: string | undefined): Pick<RawPosting, "posted_at" | "date_invalid" | "dayResolutionOnly"> {
  const day = value?.trim().match(/^(\d{4}-\d{2}-\d{2})(?:T[\d:.]+)?$/)?.[1];
  return day ? { ...postedDate(day), dayResolutionOnly: true } : postedDate(value);
}

/** An ADP requisition as a posting; the feed names no employer, so none is invented here. */
export function adpPosting(job: AdpRequisition, token: string): RawPosting {
  const location = (job.requisitionLocations ?? [])
    .map((l) => l.nameCode?.shortName?.trim())
    .filter(Boolean)
    .join("; ");
  return {
    title: job.requisitionTitle ?? "",
    company: companyFromToken(token),
    location,
    ...adpPosted(job.postDate),
    apply_url: job.itemID
      ? `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${encodeURIComponent(token)}&jobId=${encodeURIComponent(job.itemID)}`
      : "",
    snippet: "",
    remote: /remote/i.test(`${location} ${job.requisitionTitle ?? ""}`),
    // Stated on about 38% of ADP postings, in the response already being read.
    salary: adpPay(job.payGradeRange),
  };
}

/** ADP states pay as a structured range: {minimumRate, maximumRate}. */
function adpPay(
  range:
    | {
        minimumRate?: { amountValue?: number; currencyCode?: string };
        maximumRate?: { amountValue?: number; currencyCode?: string };
      }
    | undefined,
): string | null {
  const min = range?.minimumRate?.amountValue;
  const max = range?.maximumRate?.amountValue;
  if (!Number.isFinite(min) || !Number.isFinite(max) || !min || !max) return null;
  const code = range?.minimumRate?.currencyCode ?? range?.maximumRate?.currencyCode ?? "USD";
  const symbol = code === "USD" ? "$" : code === "GBP" ? "\u00a3" : code === "EUR" ? "\u20ac" : `${code} `;
  return `${symbol}${Number(min).toLocaleString("en-US")} - ${symbol}${Number(max).toLocaleString("en-US")}`;
}

/**
 * Oracle HCM (Fusion Recruiting), by company count the largest board API not
 * previously read here — 389,000 postings in the public company dataset, 96% of
 * them carrying a real date. `PostedDate` comes straight from the requisition,
 * so it is authoritative.
 *
 * The token is "<host>:<site>", because the host identifies the tenant and a
 * tenant can run several career sites.
 */
async function fetchOracle(token: string): Promise<RawPosting[] | null> {
  const [host, site = "CX_1"] = token.split(":");
  if (!host) return null;

  // Oracle serves 200 requisitions a page, from the offset named inside the finder.
  const read = await readPages<JsonRecord>(
    ORACLE_MAX_PAGES,
    async (offset) => {
      const url =
        `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions` +
        `?onlyData=true&expand=requisitionList&finder=findReqs;siteNumber=${encodeURIComponent(site)},limit=200${offset ? `,offset=${offset}` : ""}`;
      const response = await httpFetch(url, { timeoutMs: 25_000, retries: 1, publicOnly: true });
      if (!response.ok) return response.status;
      const search = rec(list(rec(await response.json()).items)[0]);
      return { rows: records(search.requisitionList), total: Number(search.TotalJobsCount) || 0 };
    },
    (job) => text(job.Id) || undefined,
  );
  if (!read) return null;
  const requisitions = read.rows;
  // The hostname is a server code ("fa-evmr" is Nokia), so it never stands in for the employer.
  const company = requisitions.length ? await oracleEmployer(host, site) : "";
  const postings = requisitions.map((job) => ({
    title: text(job.Title),
    company,
    location: text(job.PrimaryLocation),
    // Oracle dates by day, not by timestamp.
    ...postedDate(job.PostedDate && `${text(job.PostedDate)}T00:00:00Z`),
    apply_url: `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${text(job.Id)}`,
    snippet: text(job.ShortDescriptionStr).slice(0, 400),
    // Oracle states this outright on about a fifth of postings, as
    // "ORA_REMOTE" / "ORA_HYBRID" / "ORA_ONSITE" or a readable equivalent. It
    // beats reading the location text, which names a city even for remote work.
    remote: oracleRemote(job.WorkplaceTypeCode, job.WorkplaceType, job.PrimaryLocation),
    workplace: classifyWorkplace(
      `${text(job.WorkplaceTypeCode)} ${text(job.WorkplaceType)}`,
      text(job.PrimaryLocation),
    ),
    dayResolutionOnly: true,
  }));
  return pagedPostings(read, postings, "Oracle");
}

/** Pages read from one Oracle site before the read is called partial: 25 pages of 200 is 5,000 requisitions. */
const ORACLE_MAX_PAGES = 25;

/**
 * JazzHR, served on `<company>.applytojob.com`.
 *
 * Worth reading despite the public dataset recording 0% of its 145,000 postings
 * as dated: that is the dataset's crawler, not the platform. Every posting page
 * emits a schema.org JobPosting with a real `datePosted`. The board listing
 * itself carries no dates, so postings are dated when they are read individually
 * — which is what verify_jobs and the enricher already do.
 */
async function fetchJazzHr(token: string): Promise<RawPosting[] | null> {
  const response = await httpFetch(`https://${encodeURIComponent(token)}.applytojob.com/apply`, {
    headers: { accept: "text/html" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  const html = (await response.text()).slice(0, 600_000);
  const seen = new Map<string, string>();
  for (const match of html.matchAll(/href="[^"]*\/apply\/([A-Za-z0-9]{6,})\/([A-Za-z0-9-]+)"/g)) {
    if (!seen.has(match[1])) seen.set(match[1], match[2]);
  }
  return [...seen].map(([id, slug]) => ({
    title: slug.replace(/-/g, " ").trim(),
    company: companyFromToken(token),
    location: "",
    // The listing states no date; the posting page does, and the enricher reads
    // it. Returning null here is honest rather than guessing from the listing.
    posted_at: null,
    apply_url: `https://${token}.applytojob.com/apply/${id}/${slug}`,
    snippet: "",
  }));
}

/** isolved Hire is ApplicantPro on another domain: `<company>.isolvedhire.com` serves the same board feed, titles and dates included. */
function fetchIsolved(token: string): Promise<RawPosting[] | null> {
  return fetchApplicantPro(token, "isolvedhire.com");
}

/** Oracle's own workplace field where it is stated, the location text otherwise. */
function oracleRemote(code: unknown, label: unknown, location: unknown): boolean {
  const stated = `${text(code)} ${text(label)}`.trim();
  if (stated) {
    if (/remote|telecommut/i.test(stated)) return true;
    // A stated onsite or hybrid value is an answer, so do not then go guessing
    // from the location text.
    if (/onsite|on_site|hybrid/i.test(stated)) return false;
  }
  return /\bremote\b/i.test(text(location));
}

/**
 * JobScore, whose career feed is one request and unusually complete: a real
 * publish timestamp, stated pay, and an explicit remote flag.
 *
 * Nearly rejected here on a survey of a public dataset, on the grounds that its
 * feed carried no date. It carries three — the field is `opened_date`, not the
 * `posted_at` or `created_at` that was looked for. Reading the platform's own
 * payload rather than assuming its field names is the difference between
 * supporting it and dismissing it.
 */
async function fetchJobscore(token: string): Promise<RawPosting[] | null> {
  const response = await httpFetch(`https://careers.jobscore.com/careers/${encodeURIComponent(token)}/feed`, {
    headers: { accept: "application/json" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  const payload = rec(await response.json());
  const jobs = records(payload.jobs);
  const company = text(payload.company_name) || companyFromToken(token);

  return jobs.map((job) => {
    const where = [job.city, job.state, job.country].map(text).filter(Boolean).join(", ");
    return {
      title: text(job.title),
      company,
      location: text(job.location) || where,
      ...postedDate(text(job.opened_date)),
      apply_url: text(job.detail_url) || text(job.share_url) || text(job.apply_url),
      snippet: text(job.description)
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 400),
      // The flag is a sentence — "Yes | Can telecommute ..." — not a boolean.
      remote: /^yes/i.test(text(job.remote)),
      salary: job.formatted_public_compensation
        ? text(job.formatted_public_compensation)
        : job.public_salary_minimum && job.public_salary_maximum
          ? `${text(job.public_salary_minimum)} - ${text(job.public_salary_maximum)}`
          : null,
    };
  });
}

/** GoHire, on `jobs.gohire.io/<code>` (one redirect) or its full address `<name>-<code>/` (none); links are read out of the page, and postings come back undated for the enricher, as the listing states no date. */
async function fetchGoHire(token: string): Promise<RawPosting[] | null> {
  const path = encodeURIComponent(token) + (token.includes("-") ? "/" : "");
  const response = await httpFetch(`https://jobs.gohire.io/${path}`, {
    headers: { accept: "text/html" },
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;

  const html = (await response.text()).slice(0, 600_000);
  const seen = new Set<string>();
  const out: RawPosting[] = [];
  for (const match of html.matchAll(/href="(https:\/\/jobs\.gohire\.io\/([a-z0-9-]+)\/([a-z0-9-]+)-(\d+)\/?)"/gi)) {
    const [, url, , slug, id] = match;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      title: slug.replace(/-/g, " ").trim(),
      // A board's address ends in its code ("the-27th-parallel-fivs9w8z"), which is not part of the name.
      company: companyFromToken(token.includes("-") ? token.slice(0, token.lastIndexOf("-")) : token),
      location: "",
      posted_at: null,
      apply_url: url,
      snippet: "",
    });
  }
  return out;
}

/** A fetcher returns null when the board could not be read at all, [] when it is genuinely empty. */
/**
 * A BambooHR posting's location, from whichever of the two shapes it uses.
 *
 * `location` is a street address and `atsLocation` a country/state/city, and a
 * posting populates one or the other. `locationType` picks between them, but it
 * is *not* a remote flag: 0, 1 and 2 all turned out to be physical places, so
 * remoteness has to come from the words, as it does for most of these boards.
 */
export function bambooLocation(job: JsonRecord): string {
  const location = rec(job.location);
  const ats = rec(job.atsLocation);
  const parts = [
    location.city ?? ats.city,
    location.state ?? ats.state ?? ats.province,
    location.addressCountry ?? ats.country,
  ];
  return parts.filter((part) => typeof part === "string" && part.trim()).join(", ");
}

/**
 * BambooHR. The board listing names every job and dates none of them; the
 * per-posting detail endpoint states `datePosted` and `compensation`. So the
 * date costs one request per job, capped the way Rippling's is.
 *
 * `compensation` is free text rather than a range — "$55,000 to $65,000
 * annually", but also "TBD" and "Volunteer (unpaid)" — so it goes through the
 * same salary extractor as prose and comes back null when it says nothing.
 *
 * The listing carries an `isRemote` field which is null on every posting seen,
 * including ones titled "(remote, Latin America)". It is not read: a field that
 * is always null cannot distinguish "onsite" from "unstated".
 */
async function fetchBambooHr(
  token: string,
  roles?: string[],
  _wantText?: boolean,
  keywords?: string[],
  asked?: string[],
): Promise<RawPosting[] | null> {
  const base = `https://${encodeURIComponent(token)}.bamboohr.com/careers`;
  const listing = await cachedJson<{ result?: unknown }>(`${base}/list`, {
    timeoutMs: 20_000,
    retries: 1,
    headers: { Accept: "application/json" },
  });
  // A board that does not exist fails to resolve at all, so a null here is a
  // real "unreachable" rather than an empty board.
  if (!listing) return null;
  const jobs = records(listing.result);
  if (!jobs.length) return [];

  // Every listing is kept; the detail budget goes first to listings the search wants, and the rest come back undated.
  const listed = jobs.filter((job) => job.id && job.jobOpeningName);
  const toRead = new Set(
    wantedListings(listed, (job) => text(job.jobOpeningName), roles, keywords, asked).slice(
      0,
      MAX_BAMBOOHR_DATE_LOOKUPS,
    ),
  );
  const details = await mapLimit(listed, 4, async (job) => {
    if (!toRead.has(job)) return null;
    const detail = await cachedJson<{ result?: { jobOpening?: JsonRecord } }>(
      `${base}/${encodeURIComponent(String(job.id))}/detail`,
      { timeoutMs: 15_000, retries: 0, headers: { Accept: "application/json" } },
    );
    return detail?.result?.jobOpening ?? null;
  });

  return listed.map((job, index) => {
    const detail = details[index] ?? {};
    const location = bambooLocation(detail) || bambooLocation(job);
    const title = text(job.jobOpeningName);
    const posted = typeof detail.datePosted === "string" ? Date.parse(`${detail.datePosted}T00:00:00Z`) : NaN;
    return {
      title,
      company: companyFromToken(token),
      location,
      posted_at: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
      apply_url: typeof detail.jobOpeningShareUrl === "string" ? detail.jobOpeningShareUrl : `${base}/${text(job.id)}`,
      snippet: "",
      remote: /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${title}`),
      salary: extractSalary(text(detail.compensation)) || null,
      // datePosted is a calendar day with no time, so it cannot be ranked against a timestamped board to the hour.
      dayResolutionOnly: true,
      ...(toRead.has(job) ? {} : { date_skipped: true }),
    };
  });
}

/**
 * The numeric site id an ApplicantPro board keys its job feed on.
 *
 * The subdomain names the company but the feed is addressed by number, and the
 * number appears only in the board page's Vue bootstrap. So reading a board is
 * two requests rather than one — still per board, not per posting.
 */
export function applicantProDomainId(html: string): string | null {
  const match = html.match(/domainId\s*:\s*(\d+)/);
  return match ? match[1] : null;
}

/**
 * Pay as ApplicantPro states it: figures in one field, the period in another.
 *
 * The currency is nowhere in the payload, so the dollar sign is added only when
 * the posting says it is in the USA. Guessing it for everyone would quietly
 * relabel a Canadian or Australian salary, and an unmarked number is a smaller
 * lie than a wrong currency.
 */
export function applicantProPay(job: JsonRecord): string | null {
  const min = text(job?.minSalary).trim();
  const max = text(job?.maxSalary).trim();
  if (!min && !max) return null;
  const mark = text(job?.iso3).toUpperCase() === "USA" ? "$" : "";
  const frame = text(job?.payTypeFrame).trim();
  // Boards routinely state one end of the range and not the other.
  const figures = min && max ? `${mark}${min} - ${mark}${max}` : `from ${mark}${min || max}`;
  return frame ? `${figures} ${frame}` : figures;
}

/**
 * ApplicantPro. `/core/jobs/<siteId>` returns the whole board — with a posted
 * date, a workplace type and a pay range — but only when handed the same
 * `getParams` blob its own page sends; without it the endpoint returns a PHP
 * type error rather than a 400.
 *
 * The date field is `startDateRef`, the same name isolved uses, which is not a
 * coincidence: ApplicantPro is an isolved product and the two share a feed
 * shape.
 */
const APPLICANTPRO_PARAMS = JSON.stringify({
  isInternal: 0,
  showPayFrequency: 1,
  showLocation: 1,
  showEmploymentType: 1,
  showWorkplaceType: 1,
  showDate: 1,
});

async function fetchApplicantPro(token: string, domain = "applicantpro.com"): Promise<RawPosting[] | null> {
  const base = `https://${encodeURIComponent(token)}.${domain}`;
  const page = await boardCache.run(`${base}/jobs/`, () =>
    httpText(`${base}/jobs/`, { timeoutMs: 20_000, retries: 1 }),
  );
  if (!page.ok) return null;
  const siteId = applicantProDomainId(page.text);
  // The board exists but its feed cannot be addressed: unreachable, not empty.
  if (!siteId) return null;

  const feed = await cachedJson<{ data?: { jobs?: unknown } }>(
    `${base}/core/jobs/${siteId}?getParams=${encodeURIComponent(APPLICANTPRO_PARAMS)}`,
    { timeoutMs: 20_000, retries: 1, headers: { Accept: "application/json" } },
  );
  if (!feed) return null;
  const jobs = records(feed.data?.jobs);

  return jobs.map((job) => {
    const location = text(job.jobLocation) || [job.city, job.stateName].map(text).filter(Boolean).join(", ");
    const title = text(job.title).trim();
    // "Jul 29, 2026" — a calendar day, so no time of day to be had.
    const posted = Date.parse(`${text(job.startDateRef)} UTC`);
    const workplace = text(job.workplaceType).trim();
    return {
      title,
      company: companyFromToken(token),
      location,
      posted_at: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
      apply_url: text(job.jobUrl) || `${base}/jobs/${text(job.id)}`,
      snippet: "",
      // workplaceType is stated on most postings but not all; where it says
      // nothing, fall back to the words rather than calling the job onsite.
      remote: workplace
        ? /remote/i.test(workplace)
        : /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${title}`),
      workplace: classifyWorkplace(workplace, `${location} ${title}`),
      salary: applicantProPay(job),
      dayResolutionOnly: true,
    };
  });
}

/** One `<item>` of a Trakstar job feed, flattened. */
export function parseTrakstarFeed(xml: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const block of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = (name: string) =>
      block[1].match(new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`))?.[1]?.trim() ?? "";
    out.push({
      title: field("title"),
      link: field("link"),
      pubDate: field("pubDate"),
      city: field("job:locationCity"),
      state: field("job:locationState"),
      country: field("job:locationCountry"),
      positionType: field("job:positionType"),
      description: decodeEntities(decodeEntities(field("description")).replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return out;
}

/**
 * Trakstar Hire. The board page is rendered client-side, but it links a plain
 * RSS feed at `/jobfeeds/<token>` that carries the whole board with a real
 * `pubDate` — one request, no per-posting fetch, no API key.
 *
 * The feed states neither salary nor remoteness, so both come from the posting
 * text the way they do for any other board without them.
 */
async function fetchTrakstar(token: string): Promise<RawPosting[] | null> {
  const url = `https://${encodeURIComponent(token)}.hire.trakstar.com/jobfeeds/${encodeURIComponent(token)}`;
  const feed = await boardCache.run(url, () => httpText(url, { timeoutMs: 20_000, retries: 1 }));
  if (!feed.ok) return null;

  return parseTrakstarFeed(feed.text).map((item) => {
    const location = [item.city, item.state, item.country].filter(Boolean).join(", ");
    const stamp = Date.parse(item.pubDate);
    // The feed links the old recruiterbox.com host on some boards; the posting
    // is the same one, but the live host is the one that will still serve it.
    const apply = item.link.replace(/^http:/, "https:").replace(/\.recruiterbox\.com/, ".hire.trakstar.com");
    return {
      title: decodeEntities(item.title),
      company: companyFromToken(token),
      location,
      posted_at: Number.isNaN(stamp) ? null : new Date(stamp).toISOString(),
      apply_url: apply,
      snippet: item.description.slice(0, 300),
      // "Anywhere" counts in the place or title but not the description, where boilerplate such as "solutions anytime, anywhere" made on-site interns remote.
      remote:
        /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${item.title}`) ||
        /\bremote\b|work from home|\bwfh\b/i.test(item.description),
      // Every pubDate seen was midnight in the board's timezone, so the feed
      // dates a posting by day and nothing finer.
      dayResolutionOnly: true,
    };
  });
}

/**
 * Pay as Pinpoint states it, preferring its structured fields to its prose.
 *
 * `compensation` is free text and often names a currency the extractor will
 * drop — "$158,200 to $217,600 CAD" comes back as a plain dollar range. So when
 * the structured minimum and maximum are filled in they win, because they carry
 * the currency as its own field and cannot be misread.
 */
export function pinpointPay(job: JsonRecord): string | null {
  const min = text(job?.compensation_minimum).trim();
  const max = text(job?.compensation_maximum).trim();
  if (min || max) {
    const currency = text(job?.compensation_currency).trim();
    const frequency = text(job?.compensation_frequency).trim();
    const figures = min && max ? `${min} - ${max}` : `from ${min || max}`;
    return [figures, currency, frequency].filter(Boolean).join(" ");
  }
  // compensation_visible is the employer's own choice about showing pay; a
  // posting that hides it should not have it scraped back out of the prose.
  if (job?.compensation_visible === false) return null;
  return extractSalary(text(job?.compensation)) || null;
}

/**
 * Pinpoint. `/postings.json` returns the whole board without a key, stating a
 * workplace type and often pay — but no date of any kind, only `deadline_at`.
 *
 * The date is on the posting page, as schema.org JobPosting, so it costs one
 * request per posting the way Rippling and BambooHR do. Worth the requests:
 * a board that cannot be dated cannot answer the only question being asked.
 */
async function fetchPinpoint(
  token: string,
  roles?: string[],
  _wantText?: boolean,
  keywords?: string[],
  asked?: string[],
): Promise<RawPosting[] | null> {
  const feed = await cachedJson<{ data?: unknown }>(
    `https://${encodeURIComponent(token)}.pinpointhq.com/postings.json`,
    { timeoutMs: 20_000, retries: 1, headers: { Accept: "application/json" } },
  );
  if (!feed) return null;
  const jobs = records(feed.data);
  if (!jobs.length) return [];

  // Every listing is kept; the page budget goes first to listings the search wants, and the rest come back undated.
  const listed = jobs.filter((job) => job.title);
  const toRead = new Set(
    wantedListings(listed, (job) => text(job.title), roles, keywords, asked).slice(0, MAX_PINPOINT_DATE_LOOKUPS),
  );
  const pages = await mapLimit(listed, 4, async (job) => {
    if (!toRead.has(job)) return null;
    // Boards on a custom domain state that host here; it serves the same page
    // as the pinpointhq one, so whichever the board names is the one to read.
    const url = text(job.url);
    if (!url) return null;
    try {
      const page = await httpFetch(url, { timeoutMs: 15_000, retries: 0 });
      return page.ok ? parseJobPostingJsonLd((await page.text()).slice(0, 400_000), [url]) : null;
    } catch {
      return null;
    }
  });

  return listed.map((job, index) => {
    const ld = pages[index];
    const location = text(rec(job.location).name).trim();
    const city = text(rec(job.location).city).trim();
    const workplace = text(job.workplace_type).trim();
    return {
      title: text(job.title).trim(),
      company: companyFromToken(token),
      location: [city, location].filter(Boolean).join(", "),
      // A day with no time stays a day, so it is never read as a timestamp.
      ...postedDate(ld?.datePosted || undefined),
      ...(toRead.has(job) ? {} : { date_skipped: true }),
      apply_url: text(job.url),
      snippet: "",
      // The platform states this outright, so it is not guessed at.
      remote: workplace ? /remote/i.test(workplace) : false,
      workplace: classifyWorkplace(workplace, location),
      salary: pinpointPay(job) ?? salaryFromLd(ld?.baseSalary),
    };
  });
}

/**
 * Teamtailor. Every career site serves `/jobs.rss` without a key.
 *
 * There is a `/jobs.json` too, and it is the worse of the two: the RSS carries
 * `remoteStatus` and structured `tt:location` fields that the JSON feed drops,
 * for the same one request.
 */
export function parseTeamtailorFeed(xml: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const block of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = (name: string) =>
      block[1].match(new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`))?.[1]?.trim() ?? "";
    // Only the first location is taken; a posting listing several is one job.
    const place = block[1].match(/<tt:location>([\s\S]*?)<\/tt:location>/)?.[1] ?? "";
    const part = (name: string) => place.match(new RegExp(`<tt:${name}>([\\s\\S]*?)</tt:${name}>`))?.[1]?.trim() ?? "";
    out.push({
      title: field("title"),
      link: field("link"),
      pubDate: field("pubDate"),
      remoteStatus: field("remoteStatus"),
      city: part("city"),
      country: part("country"),
      department: field("tt:department"),
      description: decodeEntities(decodeEntities(field("description")).replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return out;
}

/** Teamtailor's remoteStatus: "fully" is remote, "hybrid" and "onsite" say so, and "none" or anything else states nothing. */
export function teamtailorWorkplace(status: string): Workplace | null {
  const value = status.trim().toLowerCase();
  if (value === "fully" || value === "remote") return "remote";
  if (value === "hybrid") return "hybrid";
  if (value === "onsite" || value === "on-site") return "onsite";
  return null;
}

async function fetchTeamtailor(token: string): Promise<RawPosting[] | null> {
  return teamtailorFeed(`https://${encodeURIComponent(token)}.teamtailor.com/jobs.rss`, companyFromToken(token));
}

/** A Teamtailor feed, on teamtailor.com or an employer's own careers domain; with no company given, the feed's own title names it, and a feed Teamtailor did not write gives nothing. */
async function teamtailorFeed(url: string, named?: string): Promise<RawPosting[] | null> {
  const feed = await boardCache.run(url, () => httpText(url, { timeoutMs: 20_000, retries: 1 }));
  if (!feed.ok || (!named && !/teamtailor\.com/i.test(feed.text.slice(0, 2000)))) return null;
  const company = named || decodeEntities(feed.text.match(/<channel>\s*<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? "");

  return parseTeamtailorFeed(feed.text).map((item) => {
    const location = [item.city, item.country].filter(Boolean).join(", ");
    const stamp = Date.parse(item.pubDate);
    const workplace = teamtailorWorkplace(item.remoteStatus);
    const fallback = /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${item.title}`);
    return {
      title: decodeEntities(item.title),
      company,
      location,
      posted_at: Number.isNaN(stamp) ? null : new Date(stamp).toISOString(),
      apply_url: item.link,
      snippet: item.description.slice(0, 300),
      workplace,
      remote: workplace ? workplace === "remote" : fallback,
      salary: extractSalary(item.description) || null,
    };
  });
}

/**
 * Pay as Recruitee states it: min, max, period and currency, each its own
 * field, so nothing has to be inferred and no currency can be misattributed.
 * One end of the range is often missing.
 */
export function recruiteePay(salary: JsonRecord | null | undefined): string | null {
  if (!salary) return null;
  // A zero is a field left empty, not a job that pays nothing: one Recruitee board showed "0 - 0 DKK per month".
  const stated = (value: unknown) => {
    const figure = text(value).trim();
    return /^0+(?:[.,]0+)?$/.test(figure) ? "" : figure;
  };
  const min = stated(salary.min);
  const max = stated(salary.max);
  if (!min && !max) return null;
  const currency = text(salary.currency).trim();
  const period = text(salary.period).trim();
  const figures = min && max ? `${min} - ${max}` : min ? `from ${min}` : `up to ${max}`;
  return [figures, currency, period && `per ${period}`].filter(Boolean).join(" ");
}

/**
 * Recruitee. `/api/offers/` is public, needs no key, and is the most complete
 * board feed of any platform here: a publish timestamp, a real remote boolean
 * and a fully structured salary, all in one request.
 */
async function fetchRecruitee(token: string): Promise<RawPosting[] | null> {
  const feed = await cachedJson<{ offers?: unknown }>(
    `https://${encodeURIComponent(token)}.recruitee.com/api/offers/`,
    { timeoutMs: 20_000, retries: 1, headers: { Accept: "application/json" } },
  );
  if (!feed) return null;
  const offers = records(feed.offers);

  return offers.map((offer) => {
    // published_at is when it went live; created_at is when it was drafted, and
    // can be days earlier. The question being asked is about the former.
    const stamp = Date.parse(text(offer.published_at) || text(offer.created_at).replace(" UTC", "Z").replace(" ", "T"));
    const location = text(offer.location) || [offer.city, offer.country].map(text).filter(Boolean).join(", ");
    return {
      title: text(offer.title).trim(),
      company: companyFromToken(token),
      location,
      posted_at: Number.isNaN(stamp) ? null : new Date(stamp).toISOString(),
      apply_url: text(offer.careers_url),
      snippet: "",
      remote: typeof offer.remote === "boolean" ? offer.remote : /\bremote\b/i.test(location),
      salary: recruiteePay(rec(offer.salary)),
    };
  });
}

/**
 * Collapses a Workable board's rows into one entry per job.
 *
 * The widget feed repeats a job once per location, sharing a `shortcode`: a
 * board of 65 jobs came back as 77 rows, one posting appearing three times for
 * Cape Town, Gauteng and an unnamed third. Those rows differ only in city and
 * state, so the ordinary de-duplication keeps all three — it treats a different
 * location as a different job, which is usually right and is wrong here.
 *
 * The most specific row wins, since a row naming a city says more than one
 * naming only the country.
 */
export function collapseWorkableJobs(jobs: Array<JsonRecord>): Array<JsonRecord> {
  const best = new Map<string, JsonRecord>();
  const detail = (job: JsonRecord) => [job.city, job.state, job.country].filter((part) => text(part).trim()).length;
  for (const job of jobs) {
    const key = text(job.shortcode) || text(job.url) || text(job.title);
    if (!key) continue;
    const held = best.get(key);
    if (!held || detail(job) > detail(held)) best.set(key, job);
  }
  return [...best.values()];
}

/**
 * Workable. `apply.workable.com/api/v1/widget/accounts/<account>?details=true`
 * is public and keyless — the `spi/v3` API beside it answers 401 without a
 * token, and is not needed.
 *
 * `published_on` is when the job went live and `created_at` when it was
 * drafted; those were six weeks apart on the board used to check this, so the
 * former is the only one that answers "what is new".
 */
async function fetchWorkable(token: string): Promise<RawPosting[] | null> {
  const feed = await cachedJson<{ name?: string; jobs?: unknown }>(
    `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(token)}?details=true`,
    { timeoutMs: 20_000, retries: 1, headers: { Accept: "application/json" } },
  );
  if (!feed) return null;
  const jobs = records(feed.jobs);
  if (!jobs.length) return [];

  // The feed names the employer, which beats un-slugging the token.
  const company = text(feed.name).trim() || companyFromToken(token);

  return collapseWorkableJobs(jobs).map((job) => {
    const location = [job.city, job.state, job.country]
      .map((part) => text(part).trim())
      .filter(Boolean)
      .join(", ");
    const posted = Date.parse(`${text(job.published_on)}T00:00:00Z`);
    const description = decodeEntities(text(job.description).replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    return {
      title: text(job.title).trim(),
      company,
      location,
      posted_at: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
      apply_url: text(job.url) || text(job.shortlink),
      snippet: description.slice(0, 300),
      // Stated outright, and worth trusting over the location: these postings
      // name a city and are remote anyway.
      remote:
        typeof job.telecommuting === "boolean"
          ? job.telecommuting
          : /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${text(job.title)}`),
      salary: extractSalary(description) || null,
      // published_on is a calendar day, with no time of day stated.
      dayResolutionOnly: true,
    };
  });
}

/** JobDiva writes locations back to front: "TX - San Antonio". */
export function jobDivaLocation(raw: string): string {
  const match = raw.trim().match(/^([A-Z]{2})\s*-\s*(.+)$/);
  return match ? `${match[2].trim()}, ${match[1]}` : raw.trim();
}

/**
 * How remote a JobDiva posting is, from `onsiteflexibility`.
 *
 * The name reads as a percentage of time onsite and is the opposite: across a
 * 200-job board, every posting at 100 said "Remote", "100% Remote" or "REMOTE -
 * option to work in the office if desired", those at 50 described a hybrid
 * split, and those at 0 named an office and never mentioned remote work at all.
 * So it is the share of *flexibility*, not of attendance.
 */
export function jobDivaRemote(flexibility: string): boolean {
  const value = Number(flexibility);
  return Number.isFinite(value) && value >= 50;
}

/** Pay as JobDiva states it: a rate pair plus the period, each its own field. */
export function jobDivaPay(min: string, max: string, per: string): string | null {
  const low = min.trim();
  const high = max.trim();
  if (!low && !high) return null;
  // A zero rate is the field being left empty, not a job that pays nothing.
  if (Number(low) === 0 && Number(high) === 0) return null;
  const figures = low && high && low !== high ? `$${low} - $${high}` : `$${low || high}`;
  return per.trim() ? `${figures} per ${per.trim()}` : figures;
}

/**
 * JobDiva. `/candidates/myjobs/getportaljobs.jsp?a=<token>` returns the whole
 * portal as XML — with `issuedate` to the minute, a real rate range and a
 * remote flag — and needs no key.
 *
 * Staffing portals matter more here than their size suggests: contract and W2
 * roles are exactly what general search ranks worst, because the same
 * requisition is syndicated across dozens of aggregators.
 */
async function fetchJobDiva(token: string): Promise<RawPosting[] | null> {
  const [prefix, account] = token.split(":");
  if (!prefix || !account) return null;
  const url = `https://${encodeURIComponent(prefix)}.jobdiva.com/candidates/myjobs/getportaljobs.jsp?a=${encodeURIComponent(account)}`;
  const feed = await boardCache.run(url, () => httpText(url, { timeoutMs: 25_000, retries: 1 }));
  if (!feed.ok) return null;

  const out: RawPosting[] = [];
  for (const block of feed.text.matchAll(/<job>([\s\S]*?)<\/job>/g)) {
    const body = block[1];
    const field = (name: string) =>
      body.match(new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`))?.[1]?.trim() ?? "";

    const title = decodeEntities(field("title"));
    if (!title) continue;
    // issuedate is a wall-clock time in the portal's own zone with no offset
    // stated, so it is read as UTC rather than invented.
    const issued = Date.parse(`${field("issuedate").replace(" ", "T")}Z`);
    out.push({
      title,
      // The division is the agency doing the hiring, which is the only employer
      // a staffing posting ever names — the end client is deliberately withheld.
      company: field("division") || companyFromToken(prefix),
      location: jobDivaLocation(field("location")),
      posted_at: Number.isNaN(issued) ? null : new Date(issued).toISOString(),
      apply_url: field("portal_url"),
      snippet: decodeEntities(body.replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300),
      remote: jobDivaRemote(field("onsiteflexibility")),
      salary: jobDivaPay(field("ratemin"), field("ratemax"), field("rateper")),
    });
  }
  return out;
}

/** Zoho Recruit: the public Careers portal embeds every open role in one page (`input#jobs`); a row's own `Date_Opened` dates it when the portal lists one, and `attachZohoDates` opens the large detail pages only for role matches still undated. */
async function fetchZoho(token: string): Promise<RawPosting[] | null> {
  const url = `https://${zohoHost(token)}/jobs/Careers`;
  const page = await boardCache.run(url, () => httpText(url, { timeoutMs: 20_000, retries: 1, publicOnly: true }));
  if (!page.ok) return null;
  // A catch-all or marketing response without the Careers embed is not a board.
  if (!isZohoCareersPortal(page.text)) return null;
  const jobs = zohoPublishedJobs(parseZohoJobsList(page.text));
  const company = parseZohoCompanyName(page.text, token);
  return jobs.map((job) => {
    const title = text(job.Posting_Title) || text(job.Job_Opening_Name);
    const id = text(job.id);
    return {
      title,
      company,
      location: [job.City, job.Country].filter(Boolean).join(", "),
      // Many portals list it; a missing, malformed or impossible day leaves the detail page to answer.
      posted_at: zohoDay(job.Date_Opened),
      apply_url: `https://${zohoHost(token)}/jobs/careers/${id}/${zohoTitleSlug(title)}`,
      snippet: "",
      remote: Boolean(job.Remote_Job),
      dayResolutionOnly: true,
    };
  });
}

/** Fill `posted_at` from Zoho detail pages for a capped set of postings. */
async function attachZohoDates(postings: RawPosting[]): Promise<void> {
  const need = postings.filter((p) => p.apply_url && !p.posted_at).slice(0, MAX_ZOHO_DATE_LOOKUPS);
  await mapLimit(need, 8, async (posting) => {
    // Checked like its board, since a host can resolve somewhere else by the time its detail pages are asked for.
    try {
      await assertZohoHost(new URL(posting.apply_url).hostname);
    } catch {
      return;
    }
    // Each page fails alone: a refusal marks its posting refused, anything else leaves it undated, and only cancellation stops the rest.
    try {
      const res = await boardCache.run(posting.apply_url, () =>
        httpText(posting.apply_url, { timeoutMs: 20_000, retries: 0, publicOnly: true }),
      );
      if (res.status === 401 || res.status === 403 || res.status === 429) posting.date_refused = true;
      if (!res.ok) return;
      const opened = parseZohoDateOpened(res.text);
      if (opened) posting.posted_at = opened;
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error instanceof RateLimitedError || error instanceof BlockedError) posting.date_refused = true;
    }
  });
}

/** Where a platform lets a token name a host, that host and the platform's own domain; null where a token cannot. */
function tokenHost(ref: BoardRef): { host: string; own: RegExp } | null {
  if (ref.source === "zoho") return { host: zohoHost(ref.token), own: ZOHO_OWN_DOMAIN };
  if (ref.source === "oracle") return { host: ref.token.split(":")[0] ?? "", own: /\.oraclecloud\.com$/i };
  if (ref.source === "workday")
    return { host: `${ref.token.split("/")[0] ?? ""}.myworkdayjobs.com`, own: /\.myworkdayjobs\.com$/i };
  return null;
}

/** Whether a token's host fails the rule a caller's URL is held to (SECURITY.md); a check that errors refuses. */
async function unsafeTokenHost(ref: BoardRef): Promise<boolean> {
  const named = tokenHost(ref);
  if (!named) return false;
  try {
    await assertBoardHost(named.host, named.own);
    return false;
  } catch {
    return true;
  }
}

/**
 * A fetcher may take the roles the caller asked for.
 *
 * Almost none need them: a board is read whole and titles are matched in
 * memory afterwards, which is what makes widening free. Apple is the exception
 * — six thousand roles behind a paged API — where handing the terms to its own
 * search is the difference between finding a title and never reaching it.
 */
const FETCHERS: Record<
  BoardSource,
  (
    token: string,
    roles?: string[],
    wantText?: boolean,
    keywords?: string[],
    asked?: string[],
  ) => Promise<RawPosting[] | null>
> = {
  greenhouse: fetchGreenhouse,
  lever: (token, roles, wantText) => fetchLever(token, roles, wantText),
  ashby: fetchAshby,
  smartrecruiters: fetchSmartRecruiters,
  breezy: fetchBreezy,
  workday: fetchWorkday,
  rippling: fetchRippling,
  paylocity: fetchPaylocity,
  join: fetchJoin,
  ultipro: fetchUltipro,
  personio: fetchPersonio,
  jobvite: fetchJobvite,
  adp: fetchAdp,
  oracle: fetchOracle,
  jazzhr: fetchJazzHr,
  isolved: fetchIsolved,
  jobscore: fetchJobscore,
  gohire: fetchGoHire,
  bamboohr: fetchBambooHr,
  applicantpro: (token) => fetchApplicantPro(token),
  trakstar: fetchTrakstar,
  pinpoint: fetchPinpoint,
  teamtailor: fetchTeamtailor,
  recruitee: fetchRecruitee,
  workable: fetchWorkable,
  jobdiva: fetchJobDiva,
  zoho: fetchZoho,
  dayforce: fetchDayforce,
  gem: fetchGem,
  // One employer rather than a platform, and the only way to see six thousand
  // openings that publish no markup of any kind.
  apple: (_token, roles) => fetchApple(undefined, roles),
};

/** A Teamtailor posting's path, "/jobs/8913164-frontend-engineer", which careers sites on an employer's own domain keep. */
export const TEAMTAILOR_PATH = /^https?:\/\/[^/]+\/jobs\/\d+(?:-[^/?#]*)?\/?(?:[?#]|$)/i;

/** Platforms whose feed reads a posting better than its page: the page swaps title and company, drops the place, or misses the date. */
const FEED_VERIFIED = new Set<BoardSource>(["personio", "trakstar", "breezy", "teamtailor"]);

/** A posting link reduced to the board's name and the path, so a feed's link matches the one a user pasted across .com and .de hosts, case and a trailing slash. */
function postingKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase().split(".")[0]}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return url;
  }
}

/** The posting as its board's own feed states it, for verify_jobs to read what expand_boards reads; null when the platform is not one of these or the feed cannot say. */
export async function postingFromBoard(url: string): Promise<RawPosting | null> {
  if (/^https:\/\/recruiting\.paylocity\.com\/recruiting\/jobs\/Details\/\d+/i.test(url)) return paylocityPosting(url);
  const board = boardFromUrl(url);
  if (!board && TEAMTAILOR_PATH.test(url)) {
    // A Teamtailor careers site on the employer's own domain serves the same feed beside its postings.
    const postings = await teamtailorFeed(`${new URL(url).origin}/jobs.rss`);
    const key = postingKey(url);
    return postings?.find((posting) => posting.apply_url && postingKey(posting.apply_url) === key) ?? null;
  }
  if (!board) return null;
  if (board.source === "bamboohr") return bambooPosting(board.token, url);
  if (!FEED_VERIFIED.has(board.source)) return null;
  const postings = await FETCHERS[board.source](board.token);
  const key = postingKey(url);
  return postings?.find((posting) => posting.apply_url && postingKey(posting.apply_url) === key) ?? null;
}

/** A Paylocity posting from its board's listing, which states the date its page leaves out; the page names the board only by the company id it carries. */
async function paylocityPosting(url: string): Promise<RawPosting | null> {
  const page = await httpText(url, { timeoutMs: 15_000, retries: 0, headers: { accept: "text/html" } });
  if (!page.ok) return null;
  const ids = [
    ...new Set(page.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []),
  ].slice(0, 3);
  const key = postingKey(url);
  for (const id of ids) {
    const found = (await fetchPaylocity(id).catch(() => null))?.find(
      (posting) => postingKey(posting.apply_url) === key,
    );
    if (found) return found;
  }
  return null;
}

/** One BambooHR posting from its own detail record, which states the date, place and pay the page leaves to script. */
async function bambooPosting(token: string, url: string): Promise<RawPosting | null> {
  const id = new URL(url).pathname.match(/\/careers\/(\d+)/)?.[1];
  if (!id) return null;
  const base = `https://${encodeURIComponent(token)}.bamboohr.com/careers`;
  const detail = await cachedJson<{ result?: { jobOpening?: JsonRecord } }>(`${base}/${id}/detail`, {
    timeoutMs: 15_000,
    retries: 0,
    headers: { Accept: "application/json" },
  });
  const job = detail?.result?.jobOpening;
  if (!job || !text(job.jobOpeningName)) return null;
  const title = text(job.jobOpeningName).trim();
  const location = bambooLocation(job);
  const posted = typeof job.datePosted === "string" ? Date.parse(`${job.datePosted}T00:00:00Z`) : NaN;
  return {
    title,
    company: companyFromToken(token),
    location,
    posted_at: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
    apply_url: `${base}/${id}`,
    snippet: "",
    remote: /\bremote\b|work from home|\bwfh\b|anywhere/i.test(`${location} ${title}`),
    salary: extractSalary(text(job.compensation)) || null,
    dayResolutionOnly: true,
  };
}

/**
 * Turns a board token into something presentable — "finni-health" reads as
 * "Finni Health". Only separators and casing are touched: a run-together slug
 * like "redcellpartners" cannot be split without guessing, and a wrong guess
 * would be worse than a lowercase name.
 */
/**
 * A token that is an opaque id rather than a name.
 *
 * ADP addresses a board by a GUID `cid`, and title-casing one produced
 * "E95460cb A685 45c6 99ea 7ca0b71dda2c" on 38 cards — unreadable and
 * unsearchable. ADP publishes the employer's name nowhere in its API
 * (`organizationalUnits` comes back empty and the page title is "Recruitment"),
 * so the honest answer is that the name is unknown.
 */
function isOpaqueToken(token: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token.trim());
}

/**
 * Three-letter brands written as words rather than initials.
 *
 * Held to three letters deliberately. At four the risk flips — Sage, Okta,
 * Zoom and Meta are words, not initials — and even at three a few brands are
 * words, so those are named here rather than guessed at.
 */
const SHORT_NAME_EXCEPTIONS = new Set(["box", "wix", "aol", "nio", "elf"]);

/** The employer a board posting names, or the catalog's record when the feed names none or only a name guessed from the token; a missing name is kept rather than invented. */
/** A form's sample text standing where a name belongs, as one catalog row had "Company name". */
const PLACEHOLDER_NAME =
  /^(?:the\s+|your\s+)?(?:company|employer|organi[sz]ation)(?:\s+name)?$|^(?:n\/?a|tbd|test|example)$/i;

function boardCompany(stated: string, board: BoardRef): string {
  const recorded = board.name?.trim();
  if (!recorded || PLACEHOLDER_NAME.test(recorded))
    return PLACEHOLDER_NAME.test(stated.trim()) ? companyFromToken(board.token) : stated;
  return !stated.trim() || stated === companyFromToken(board.token) ? recorded : stated;
}

export function companyFromToken(token: string): string {
  if (isOpaqueToken(token)) return "";
  return token
    .replace(/[-_]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => {
      if (word !== word.toLowerCase()) return word;
      // Initials, not a word: "asx" is ASX, "fmr" is FMR, "3m" is 3M. Only up
      // to three characters, and only letters and digits — a dot or a longer
      // wordmark is lower-cased on purpose (impact.com, 7shifts, project44).
      if (word.length <= 3 && /^[0-9]*[a-z]+$/.test(word) && !SHORT_NAME_EXCEPTIONS.has(word)) {
        return word.toUpperCase();
      }
      return word.length > 1 ? word[0].toUpperCase() + word.slice(1) : word;
    })
    .join(" ");
}

/** Functions with managers of their own, so "Product Marketing Manager" and "Engineering Manager, Product" are not product managers. */
const OTHER_FUNCTIONS = new Set(
  "marketing engineering sales account accounts design finance support recruiting legal hr people talent program project business pricing operations partnerships revenue quality qa test safety".split(
    " ",
  ),
);
const MANAGES = /^(?:manager|director|lead|head|vp|chief)s?$/;
/** Functions never a job family's own field, so a title heading one of them heads nothing else. */
const HEADS_APART = new Set(
  "people talent hr recruiting marketing sale sales finance legal support partnership partnerships revenue".split(" "),
);

/** Engineering and design disciplines outside software, so "Director of Engineering" does not reach "Director of Mechanical Engineering" nor "Design Manager" an "Instructional Design Manager". */
const DISCIPLINES = new Set(
  "mechanical civil manufacturing electrical chemical structural industrial environmental biomedical aerospace instructional".split(
    " ",
  ),
);

/** The separators between a title's parts as written: " - ", " | ", commas, brackets, slashes, colons and bullets. */
const TITLE_PARTS = /\s+[-\u2013\u2014|]\s+|[,(/:;[\u2022\u00b7]/;

/** Words naming QA, after which "Engineering" is still QA. */
const QA_FIELD = new Set(["qa", "qe", "sqa", "quality", "assurance", "test", "testing"]);

/** Whether a title holding all of a management role's words names the manager of a different function. */
function managesSomethingElse(title: string, role: string, written: string = title): boolean {
  const split = (value: string): string[] =>
    [
      ...(value
        .toLowerCase()
        .replace(/&|\//g, " and ")
        .match(/[\p{L}\p{N}+#]+/gu) ?? []),
    ].map(singularWord);
  const [words, asked] = [split(title), split(role)];
  if (!asked.some((word) => MANAGES.test(word))) return false;
  // A role word asks for its title forms too, so "director of engineer", a loose spelling, still asks for engineering.
  const askedFor = (word: string) => asked.includes(word) || asked.some((a) => STEMS[a]?.includes(word));
  // Both sides are singular here, so "operation" is looked up as the "operations" the list holds.
  const isFunction = (word: string) =>
    OTHER_FUNCTIONS.has(word) || OTHER_FUNCTIONS.has(`${word}s`) || DISCIPLINES.has(word);
  const other = (word?: string) => word !== undefined && isFunction(word) && !askedFor(word);
  // "Engineering" after a QA word is QA's own work, so "Head of QA Engineering" heads QA.
  const qaWork = (before: string | undefined, word: string | undefined) =>
    word === "engineering" && QA_FIELD.has(before ?? "");
  const follows = (at: number) => asked.every((word, i) => [word, `${word}s`].includes(words[at + i] ?? ""));
  // The role written out settles it, unless it runs on into another function, as "Director of Product Marketing" does.
  if (
    words.some(
      (_, at) =>
        follows(at) &&
        !(
          asked.includes("of") &&
          other(words[at + asked.length]) &&
          !qaWork(words[at + asked.length - 1], words[at + asked.length])
        ) &&
        !DISCIPLINES.has(words[at - 1] ?? ""),
    )
  ) {
    return false;
  }
  // Read from the title as written, whose separators survive: "Head of People - AI Platform" heads people, while "Director of Business Operations" still directs the operations that follow in the same part.
  const headsOther = written
    .split(TITLE_PARTS)
    .map(split)
    .some((part) =>
      part.some(
        (word, at) =>
          MANAGES.test(word) &&
          part[at + 1] === "of" &&
          HEADS_APART.has(part[at + 2] ?? "") &&
          !askedFor(part[at + 2] ?? "") &&
          !askedFor(part[at + 3] ?? "") &&
          part[at + 3] !== "and",
      ),
    );
  if (headsOther) return true;
  return words.some((word, at) =>
    MANAGES.test(word)
      ? other(words[at - 1]) && !qaWork(words[at - 2], words[at - 1]) && words[at - 2] !== "and"
      : askedFor(word) &&
        word !== "of" &&
        // "Director, Sales Engineering" heads sales engineering, not engineering; other functions are shared, so "Director of Business Operations" is still a director of operations.
        ((other(words[at + 1]) && !qaWork(word, words[at + 1])) ||
          ((word === "engineering" || word === "design") && other(words[at - 1]))),
  );
}

/** Words that make a title a recruiting job. */
const RECRUITS = ["recruiter", "recruiters", "sourcer", "sourcers", "recruiting"];

/** Words after a recruiting word that make it the thing a job works on, as in "Recruiting Platform" or "Recruiting Analytics". */
const RECRUITING_WORK = new Set([
  "platform",
  "platforms",
  "tools",
  "tooling",
  "analytics",
  "systems",
  "system",
  "product",
  "products",
  "technology",
  "tech",
  "software",
  "data",
  "experience",
  "team",
  "infrastructure",
  "automation",
  "integrations",
  "marketplace",
  "ai",
]);

/** Whether a title's occupation is recruiting: a recruiting word not followed by what a job builds, except "Recruiting" standing alone after the first part, which names a team. */
export function namesRecruiter(title: string): boolean {
  return title
    .toLowerCase()
    .split(TITLE_PARTS)
    .some((part, index) => {
      const words = part.split(/[^a-z0-9+#]+/).filter(Boolean);
      return words.some((word, at) => {
        if (!RECRUITS.includes(word)) return false;
        const next = words[at + 1];
        if (next && RECRUITING_WORK.has(next)) return false;
        return !(word === "recruiting" && !next && index > 0);
      });
    });
}

/** Title words that name a role word's field or work, so "QA Engineer" finds "Head of QA Engineering" and "Test Engineer" finds "AI Testing Engineer". */
const STEMS: Record<string, string[]> = Object.assign(Object.create(null) as Record<string, string[]>, {
  engineer: ["engineering"],
  test: ["testing"],
});

/** Words that may follow a field word in a title still about that field's own job: its leaders, its engineers and its levels, but not "Recruiter" or "Program Manager". */
const FIELD_TAIL = new Set(
  "manager managers lead leader director head vp intern internship engineer analyst architect specialist team supervisor senior sr staff principal i ii iii iv v".split(
    " ",
  ),
);

/** The field words in a title that name its own job: nothing after them in their part of the title, or only words of FIELD_TAIL. */
function fieldWordsOf(haystack: string): Set<string> {
  const out = new Set<string>();
  for (const part of haystack.split(TITLE_PARTS)) {
    const words = part.split(/[^a-z0-9+#]+/).filter(Boolean);
    words.forEach((word, at) => {
      if (words.slice(at + 1).every((next) => FIELD_TAIL.has(next))) out.add(word);
    });
  }
  return out;
}

/** Nouns that name a job, so a title part holding one names an occupation. */
const JOB_NOUNS = new Set(
  "manager managers director head lead leader vp coordinator analyst specialist consultant administrator officer owner partner designer scientist engineer architect recruiter assistant associate representative developer".split(
    " ",
  ),
);

/** Words that leave a part about its field's own leaders and levels rather than another job: the field tail, plus joining, place and arrangement words. */
const PLAIN_PART = new Set([
  ...FIELD_TAIL,
  ..."of the and remote hybrid onsite contract temporary vice president".split(" "),
]);

/** Whether another part of the written title names a job other than the role's, as "Technical Program Manager, Software Engineering" and "Head of People - AI Engineering" do, in either order, while "Software Engineer - Robot Testing" still names the engineer a "Test Engineer" search asks for. */
function fieldBesideOtherJob(title: string, stem: string, roleWords: string[]): boolean {
  const parts = title
    .toLowerCase()
    .split(TITLE_PARTS)
    .map((part) => part.split(/[^a-z0-9+#]+/).filter(Boolean));
  const field = parts.findIndex((words) => words.includes(stem));
  return parts.some(
    (words, at) =>
      at !== field &&
      words.some((word) => JOB_NOUNS.has(word) && !roleWords.includes(singularWord(word))) &&
      words.some((word) => !PLAIN_PART.has(word)),
  );
}

/** Loose title match: every word of some role term appears in the title. */
/**
 * Company names implied by URLs that embed an ATS board on their own site.
 *
 * The query parameter is the tell, and each platform has its own:
 * `gh_jid` for Greenhouse, `lever-*` for Lever, `ashby_jid` for Ashby. Their
 * presence says a board exists behind this host even though the host is not the
 * platform's. The registrable label is the company's best-known name and is
 * what a board token is usually built from, so it goes to `resolveBoards`,
 * which probes candidates rather than trusting the guess.
 */
export const EMBED_PARAMS = ["gh_jid", "gh_src", "ashby_jid", "lever-origin", "lever-source"];

/**
 * The company a Workable search URL is about.
 *
 * jobs.workable.com is Workable's own job search, not an employer's board, and
 * its URLs name neither the account nor anything boardFromUrl can read:
 *
 *   jobs.workable.com/view/bkp6qhudDKrRnfe8fr4PMa/remote-qa-engineer-in-peru-at-sur
 *
 * Search returns this form constantly — a whole platform's results arrived as
 * zero identifiable boards, with no warning — and the slug is the only place
 * the employer appears. The trailing "-at-<company>" is that name, and the
 * resolver probes Workable, so the pair is enough.
 */
export function workableSearchCompany(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.hostname.replace(/^www\./, "").toLowerCase() !== "jobs.workable.com") return null;
  const slug = decodedSegments(url.pathname)?.pop() ?? "";
  // "...-in-<place>-at-<company>": the last "-at-" wins, because a place can
  // contain one and the company is always last.
  const at = slug.toLowerCase().lastIndexOf("-at-");
  if (at < 0) return null;
  const name = slug
    .slice(at + 4)
    .replace(/[.\s]+$/, "")
    .trim();
  return name.length > 1 ? name : null;
}

export function embeddedBoardCompanies(urls: string[]): string[] {
  const out = new Set<string>();
  for (const raw of urls) {
    const workable = workableSearchCompany(raw);
    if (workable) {
      out.add(workable);
      continue;
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    // Only when the URL is not already a board we can read directly.
    if (boardFromUrl(raw)) continue;
    if (!EMBED_PARAMS.some((p) => url.searchParams.has(p))) continue;
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    const label = host.split(".")[0];
    // "careers.acme.com" and "jobs.acme.com" name the company one label along.
    const name = ["careers", "jobs", "job", "apply", "boards", "work"].includes(label) ? host.split(".")[1] : label;
    if (name && name.length > 1) out.add(name);
  }
  return [...out];
}

/** Brazilian and US state codes, which job boards append to a city as "Salvador/BA" or "Austin/TX"; RN is left out because in a title it is a registered nurse. */
const STATE_CODES =
  "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RS RO RR SC SP SE TO AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MI MN MO NE NV NH NJ NM NY NC ND OH OK OR RI SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  );

/** A title whose last part, after a dash, bar or comma, is a capitalised place name, a slash and a state code. */
const PLACE_STATE_SUFFIX = new RegExp(
  `(\\s[-\u2013\u2014|,]\\s*[^-\u2013\u2014|,/]*\\p{Lu}\\p{Ll}{2,})\\s*/\\s*(?:${STATE_CODES.join("|")})\\s*$`,
  "u",
);

/**
 * Whole words, not substrings.
 *
 * This used to be `haystack.includes(word)`, which matched inside other words
 * and let short, common ones through constantly:
 *
 *   "qa"   matched "Qatar"       -> "Sales Engineer - Qatar" was a QA role
 *   "in"   matched "Integration" -> "Software Engineer in Test" matched
 *                                   "Software Test & Integration Engineer"
 *   "test" would match "contest", "latest", "protest"
 *
 * Both examples are real, from a 391-posting sweep on 2026-08-28. The failure is
 * quiet and looks like a widening problem, which sends anyone debugging it to
 * the synonym table instead of here.
 *
 * A trailing "s" is allowed so "Software Engineers" still matches "Software
 * Engineer", and punctuation counts as a boundary so "QA/QC Engineer" and
 * "SDET II" still match.
 */
export function titleMatches(title: string, roles: string[]): boolean {
  if (!roles.length) return true;
  // Both sides are compared in one spelling, so "Sr. ML Engineer" and "Senior Machine Learning Engineer" read alike; a trailing "Place/XX" state code is a location, so "Salvador/BA" is not a business analyst.
  const haystack = normalizeTitle(title.replace(PLACE_STATE_SUFFIX, "$1"), true);
  const titleWords = haystack.split(/[^a-z0-9+#]+/).filter(Boolean);
  const titleWordSet = new Set(titleWords);
  // A recruiter for a role is not that role, wherever the title names the occupation, unless the search is for recruiters; recruiting as the product or team a job works on is not the occupation.
  if (namesRecruiter(title) && !roles.some((role) => /recruit|sourc|talent/i.test(role))) return false;
  // Worked out only when a role word has a field form to look for, and from the title as written too, since normalizing turns the " - " before a team name into a space.
  let fieldWords: Set<string> | undefined;
  // Two title words written together, so a search for "datascientist" finds "Data Scientist", as AugLy's split and merge perturbations show people type.
  const joinedTitleWords = new Set(
    titleWords
      .slice(1)
      .map((word, i) => titleWords[i]! + word)
      .filter((joined) => joined.length >= 6),
  );
  // A word of letters, digits, + and # is looked up in the title's words; only a word with other punctuation, such as "r&d", needs the slower pattern.
  const literally = (word: string) => {
    if (/^[a-z0-9+#]+$/.test(word)) return titleWordSet.has(word) || titleWordSet.has(`${word}s`);
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}s?([^a-z0-9]|$)`, "i").test(haystack);
  };
  const hasWord = (word: string, roleWords: string[] = []) => {
    return (
      literally(word) ||
      (STEMS[word]?.some(
        (stem) =>
          titleWordSet.has(stem) &&
          (fieldWords ??= new Set([...fieldWordsOf(haystack), ...fieldWordsOf(title.toLowerCase())])).has(stem) &&
          !fieldBesideOtherJob(title, stem, roleWords),
      ) ??
        false) ||
      joinedTitleWords.has(word) ||
      shortFormsOf(word).some((short) => titleWordSet.has(short)) ||
      titleWords.some((titleWord) => typoOf(word, titleWord))
    );
  };
  const hasFieldForm = (word: string) => {
    const other = fieldFormOf(word);
    return other !== undefined && hasWord(other);
  };
  // Every search word is in the title, or two adjacent search words are one title word, as "Supply Chain" is in "Supplychain Analyst"; `field` also takes a job's field for the job.
  const hasAll = (words: string[], field: boolean, from = 0): boolean =>
    from >= words.length ||
    ((hasWord(words[from]!, words) || (field && hasFieldForm(words[from]!))) && hasAll(words, field, from + 1)) ||
    (from + 1 < words.length &&
      (words[from]! + words[from + 1]!).length >= 6 &&
      titleWordSet.has(words[from]! + words[from + 1]!) &&
      hasAll(words, field, from + 2));
  // "Software Engineering Intern" and "Software Engineering Lead" are the role named by its field; an intern is never the manager its title names, but a lead titled manager or director is a different job.
  const fieldForm =
    EARLY_CAREER.test(haystack) ||
    (EARLY_OR_LEAD.test(haystack) && !/\b(?:manager|director|head|vp|vice president)\b/.test(haystack));
  // A sales engineer is presales work whatever else the title names, so a search for another kind of engineer does not find one, unless a slash or pipe names a second job beside it ("Solutions Architect / Sales Engineer").
  const salesEngineer = title
    .split(/\s*\|\s*|\s+\/\s*|\s*\/\s+/)
    .filter((part) => part.trim())
    .every((part) => /\bsales engineer/.test(normalizeTitle(part, true)));
  return roles.flatMap(spellingsOf).some((role) => {
    if (salesEngineer && /\w+ engineer/.test(role) && !/\b(?:pre)?sales?\b/.test(role)) return false;
    const written = role.split(/\s+/).filter(Boolean);
    const meaningful = written
      .map(trimEdgePunctuation)
      .filter((word) => word && !FILLER_WORDS.has(word))
      .map(singularWord);
    // A role of filler words alone keeps them, so it still matches only itself rather than every title; a country typed after the title is a place, not a title word.
    const words = withoutTrailingPlaces(meaningful.length ? meaningful : written);
    if (hasAll(words, false)) return !managesSomethingElse(haystack, written.map(singularWord).join(" "), title);
    return fieldForm && hasAll(words, true);
  });
}

/** Each role's searches in the one spelling, kept because a board read asks the same few roles of every posting. */
const roleSpellingCache = new Map<string, string[]>();
function spellingsOf(role: string): string[] {
  let spellings = roleSpellingCache.get(role);
  if (!spellings) {
    spellings = [...new Set(roleSpellings(role).flatMap(looseSpellings))];
    if (roleSpellingCache.size > 5_000) roleSpellingCache.clear();
    roleSpellingCache.set(role, spellings);
  }
  return spellings;
}

const EDGE_PUNCTUATION = new Set([",", ";", ":", "(", ")", '"', "'"]);

/** A word without the commas, quotes and brackets at its ends, trimmed by index because the anchored regex for it backtracks polynomially. */
function trimEdgePunctuation(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && EDGE_PUNCTUATION.has(word[start]!)) start++;
  while (end > start && EDGE_PUNCTUATION.has(word[end - 1]!)) end--;
  return word.slice(start, end);
}

/** Words a role can hold that a title may leave out: "Director of Quality Assurance" is posted as "Director, Quality Assurance". */
const FILLER_WORDS = new Set(["of", "the", "and", "&", "for", "a", "an", "-", "–", "|", "/"]);

/** Countries and regions people type after a title, in the matcher's spelling ("united states" is read as "usa"); no posting title carries them, so they are read as places. */
const PLACE_WORDS = new Set([
  "usa",
  "us",
  "uk",
  "canada",
  "india",
  "australia",
  "germany",
  "ireland",
  "europe",
  "emea",
  "apac",
  "latam",
  "philippines",
  "singapore",
  "brazil",
  "mexico",
  "japan",
  "france",
  "spain",
  "italy",
  "portugal",
  "netherlands",
  "poland",
  "romania",
  "ukraine",
  "sweden",
  "norway",
  "denmark",
  "finland",
  "switzerland",
  "austria",
  "belgium",
  "israel",
  "uae",
  "dubai",
  "pakistan",
  "bangladesh",
  "nigeria",
  "kenya",
  "egypt",
  "argentina",
  "colombia",
  "chile",
  "peru",
  "vietnam",
  "indonesia",
  "malaysia",
  "thailand",
  "emirates",
]);

/** Two-word countries people type after a title, read as places the same way. */
const PLACE_PHRASES = new Set([
  "new zealand",
  "south africa",
  "saudi arabia",
  "hong kong",
  "costa rica",
  "south korea",
]);

/** A role's words without the places typed after it, keeping at least one word. */
function withoutTrailingPlaces(words: string[]): string[] {
  let end = words.length;
  for (;;) {
    // Longest place first, so "united arab emirates" goes whole rather than leaving "united arab"; role words arrive singular, so "philippines" is "philippine" here.
    const tail = (n: number) => words.slice(end - n, end).join(" ");
    if (end > 3 && tail(3).replace(/s?$/, "s") === "united arab emirates") end -= 3;
    else if (end > 2 && PLACE_PHRASES.has(tail(2))) end -= 2;
    else if (end > 1 && (PLACE_WORDS.has(words[end - 1]!) || PLACE_WORDS.has(`${words[end - 1]}s`))) end--;
    else break;
  }
  return end === words.length ? words : words.slice(0, end);
}

/** The places at the end of a role as written, including the spelled-out forms the matcher reads as one word. */
const TRAILING_PLACES = new RegExp(
  `(?:\\s+(?:united states|united kingdom|united arab emirates|${[...PLACE_PHRASES, ...PLACE_WORDS].join("|")}))+\\s*$`,
  "i",
);

/** What a search says about places typed into its roles, one line per role, or nothing. */
export function rolePlaceNotes(roles: string[]): string[] {
  return roles.flatMap((role) => {
    const [place] = rolePlaceWords([role]);
    return place
      ? [
          `Read "${place}" in "${role.trim()}" as a place, not part of the job title, so titles match without it. Titles do not filter by place: use location or catalog_country for that.`,
        ]
      : [];
  });
}

/** The countries and regions typed at the end of these roles, as written, so a search can say it read them as places rather than title words. */
export function rolePlaceWords(roles: string[]): string[] {
  return roles.flatMap((role) => {
    const place = ` ${role.trim()}`.match(TRAILING_PLACES)?.[0];
    // A role that is only a place keeps it as its title, as the matcher does.
    return place && place.trim().length < role.trim().length ? [place.trim().toLowerCase()] : [];
  });
}

/** Levels that keep a title the same job: an intern, apprentice, graduate or lead of it. */
const EARLY_CAREER = /\b(?:intern(?:ship)?|co-?op|apprentice(?:ship)?|trainee|working student)\b/;
const EARLY_OR_LEAD = /\b(?:intern(?:ship)?|co-?op|apprentice(?:ship)?|trainee|graduate|working student|lead)\b/;

/**
 * Expands search hits into whole ATS boards, and keeps what is genuinely new.
 *
 * Search engines rank by relevance, which correlates with age, so a brand-new
 * posting rarely surfaces — but the *company* does. Greenhouse, Lever and Ashby
 * each publish their full board in a single request, with an authoritative
 * publish timestamp per posting. So one stale hit is enough to find everything
 * that company posted today, including jobs no search would ever return.
 *
 * Stateless by construction: board tokens are rediscovered from the search
 * results each run, never stored.
 */
/** How long an expand_boards tool call reads before answering with what it has, since MCP clients commonly give up on a call at 60 seconds. */
const expandBudgetMs = () => {
  const raw = Number(process.env.BJS_EXPAND_BUDGET_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 50_000;
};

/** expandBoards under the tool call's own time limit, so a long board read returns partial results rather than outliving the client. */
export function expandBoardsWithBudget(input: ExpandBoardsInput): Promise<ExpandBoardsResult> {
  return withDeadline(expandBudgetMs(), () => expandBoards(input));
}

export async function expandBoards(input: ExpandBoardsInput): Promise<ExpandBoardsResult> {
  const started = Date.now();
  const warnings: string[] = rolePlaceNotes(input.roles ?? []);

  // Named companies become boards before anything else, so they expand exactly
  // as a board found through search would.
  let named: BoardRef[] = [];
  // Most ATS customers embed their board in their own careers site rather than
  // linking out to it, so the URL search returns is theirs, not the platform's:
  //   avepoint.com/careers/job-detail?gh_jid=6250265
  // boardFromUrl reads nothing from that host, so every such employer was
  // unreachable through board expansion — 15 of the 24 postings Google found
  // and this tool missed, in one Greenhouse cell, were a single company of this
  // shape whose board holds 301 postings.
  //
  // The embed parameter names the platform, and the host names the company, so
  // the pair is enough to go through the resolver that already probes tokens.
  const embedded = embeddedBoardCompanies(input.urls ?? []);
  const toResolve = [...(input.companies ?? []), ...embedded];
  if (toResolve.length) {
    const resolved = await resolveBoards(toResolve);
    named = resolved.boards.map(({ source, token, region }) => ({ source, token, ...(region ? { region } : {}) }));
    // An embedded-board guess that does not resolve is not worth reporting: the
    // caller never named that company, and the URL it came from is still
    // covered by whatever else the search returned.
    const unresolved = resolved.unresolved.filter((c) => !embedded.includes(c));
    if (unresolved.length) {
      // "No board found" and "no open roles" are different answers, and only
      // the second is about the company.
      warnings.push(
        `No expandable board found for: ${unresolved.join(", ")}. ` +
          "Tried Greenhouse, Lever, Ashby, Workable, BambooHR and Zoho Recruit. " +
          "They may use another ATS, or post under a different name.",
      );
    }
    // Every board is still expanded, since any may be the one meant; said before any is fetched, so it claims nothing about which answered.
    for (const { company, boards } of resolved.ambiguous ?? []) {
      const list = boards.map((b) => `${b.source}:${b.token} (${[b.industry, b.country].filter(Boolean).join(", ")})`);
      warnings.push(
        `"${company}" matches ${boards.length} listed boards that may be different employers: ${list.join("; ")}. ` +
          "Every one of them is being expanded; pass the right one in `boards` to read only it.",
      );
    }
    // Named rather than hidden: the caller may know that a board which answered to the name is the right one after all.
    const refused = resolved.rejected.filter((r) => unresolved.includes(r.company));
    if (refused.length) {
      const why = (r: (typeof refused)[number]) =>
        r.name
          ? `names itself "${r.name}"`
          : `names no company, and "${r.token}" is only the first word of "${r.company}"`;
      warnings.push(
        `Not used, because nothing shows the board is that company's: ` +
          `${refused.map((r) => `${r.source}:${r.token} ${why(r)}`).join("; ")}. ` +
          "Pass one in `boards` to read it anyway.",
      );
    }
  }
  const keywords = (input.keywords ?? []).map((k) => k.trim()).filter(Boolean);
  // Description text is only worth its payload when something will read it.
  const wantText = keywords.length > 0;
  const freshnessHours = input.freshness_hours ?? 24;
  // 0 means no limit, and no limit is the point: this tool exists to find every
  // relevant posting, however long that takes. A ceiling here is not a safety
  // rail, it is a silent wrong answer — a board with more matches than the cap
  // simply loses the remainder, and for the whole 2026-08-26 validation run
  // nothing said so.
  const limit = resultLimit(input.limit, 50);
  const now = Date.now();
  const cutoff = now - freshnessHours * 3600_000;

  // Dedupe boards: many search hits point at the same company.
  const byKey = new Map<string, BoardRef>();
  // The same board reached two ways keeps every name either way gave it, and one reached without a name takes the catalog's, so exclusions and the company shown never depend on how the board was passed.
  const addBoard = (ref: BoardRef) => {
    const key = `${ref.source}:${ref.token}`;
    const name = ref.name?.trim() || byKey.get(key)?.name?.trim() || catalogName(ref.source, ref.token);
    // A Lever region a link stated outlives a later mention of the same board that did not state one.
    const region = ref.region ?? byKey.get(key)?.region;
    byKey.set(key, { ...ref, ...(name ? { name } : {}), ...(region ? { region } : {}) });
  };
  for (const board of named) addBoard(board);
  for (const ref of input.boards ?? []) addBoard(ref);
  for (const url of input.urls ?? []) {
    const ref = boardFromUrl(url);
    if (ref) addBoard(ref);
  }
  // Dropped here, not in the search clause: these postings arrive through
  // direct board reads, where no query operator applies. Named with the reason
  // rather than silently skipped, so a caller who asked for one by name learns
  // why it is missing.
  const excluded: string[] = [];
  const rejected: NonNullable<ExpandBoardsResult["meta"]["boards_rejected"]> = [];
  for (const key of [...byKey.keys()]) {
    const ref = byKey.get(key)!;
    const reason = excludedBoardReason(ref.source, ref.token);
    if (reason) {
      byKey.delete(key);
      excluded.push(`${key} (${reason})`);
      rejected.push({ source: ref.source, token: ref.token, reason: "excluded" });
    }
  }
  if (excluded.length) {
    warnings.push(
      `Skipped ${excluded.length} board(s) whose postings are not distinct openings: ` +
        `${excluded.join("; ")}. Expand the hiring company's own board instead.`,
    );
  }
  // A token that names a host is held to the rule a caller's URL is: a plain hostname that resolves publicly.
  const checked = await Promise.all([...byKey].map(async ([key, ref]) => ((await unsafeTokenHost(ref)) ? key : null)));
  const unsafe = checked.filter((key): key is string => key !== null);
  for (const key of unsafe) {
    const ref = byKey.get(key)!;
    rejected.push({ source: ref.source, token: ref.token, reason: "unconfirmed_host" });
    byKey.delete(key);
  }
  if (unsafe.length) {
    warnings.push(
      `Skipped ${unsafe.length} board(s) whose host could not be confirmed as a public web address: ${unsafe.join(", ")}.`,
    );
  }

  const boards = [...byKey.values()];

  if (!boards.length) {
    return empty(
      rejected,
      warnings.concat(
        `No board could be identified from those URLs. ${Object.keys(FETCHERS).length} ATS platforms ` +
          "publish a whole board with publish timestamps — list_sources names them — and " +
          "any other platform has to be verified posting by posting with verify_jobs. " +
          "If you know the employer by name, pass `companies` instead: a board whose " +
          "indexed postings do not match your query is invisible to search.",
      ),
      started,
    );
  }

  const asked = (input.roles ?? []).filter((r) => r.trim());
  // Widening is free here: the postings are already in memory, so matching more
  // titles against them costs nothing and only ever finds more. Computed before
  // the fetch because a fetcher may take the roles — see FETCHERS.
  const roles = input.widen_roles === false ? asked : widenRoles(asked, input.role_breadth ?? "broad");
  // The titles the caller wrote, which a capped detail read spends its budget on first; a sweep hands over its roles already widened and names them separately.
  const askedFor = (input.asked_roles ?? asked).map((role) => role.trim()).filter(Boolean);

  const maxAge = input.max_age_ms ?? 0;
  let servedFromCache = 0;
  /** Boards the caller's deadline cut off — untested, not unreachable. */
  const unread = new Set<string>();
  /**
   * Boards the platform throttled us on — ours, not theirs.
   *
   * A 429 says the board is fine and we asked too fast. Reporting it as
   * unreachable blames the token or the company's privacy settings for our own
   * request rate, and a sweep that trips a limit then reports a fraction of the
   * platform as though that were its contents. Measured on 2026-08-27: a
   * full-platform Workable sweep came back 12.5% reachable and Recruitee 37.6%,
   * against 94-100% for platforms that tolerate the same pace.
   */
  const throttled = new Set<string>();
  /**
   * Boards whose server failed on us — theirs, not ours, and not a verdict.
   *
   * Kept apart from `unreachable` because the two say different things to the
   * reader. Unreachable means we looked and found nothing to read; this means
   * the server broke before it could tell us either way, so the board is not
   * blacklisted and the warning does not accuse the employer of hiding it.
   */
  const failed = new Set<string>();
  // Boards that answered in markup this version cannot parse: a gap in the reader, said as such rather than as an empty or private board.
  const unparseable = new Set<string>();
  // Postings whose date page refused the read, so their missing date is this network's, not the employer's.
  const dateRefused = new Set<string>();
  // Boards a reader could only partly read, with why, so a short board is never mistaken for a small one.
  const partlyRead = new Map<string, string>();
  const dateSkipped = new Set<string>();
  // Matching postings an include_undated: false caller loses only because their date could not be read here, counted so the cut is never silent.
  const unreadDatesDropped = { refused: 0, skipped: 0 };
  // Matching postings dated only to a day, left out of a window shorter than a day, counted so the cut is never silent.
  let dayOnlyCut = 0;
  let abroadCut = 0;
  const judgePlace = locationJudge(input.location);

  /** Records dropped because a required field was not text; reported, never silent. */
  let malformed = 0;
  const askedKey = [...new Set(askedFor.map((role) => role.toLowerCase()))].sort().join("|");
  const perBoard = await mapLimit(boards, 4, async (board) => {
    // Greenhouse needs descriptions for bulk salary extraction in ordinary
    // expansion, but not while a sweep explicitly defers salary until after
    // cross-page ranking. Keywords always need the text regardless.
    const fetchText = wantText || (board.source === "greenhouse" && !input.defer_salary);
    /**
     * Whether the postings carry their description text is part of what a board
     * was read *as*, so it belongs in the key.
     *
     * It used to be left out, and a keyword search that ran after a sweep read
     * the same board answered from the sweep's copy — which has no text,
     * because a sweep has no use for it. `mentionsAny` then matched every
     * keyword against an empty string and the search reported no results, which
     * is the worst shape a bug can take here: a confident, complete-looking
     * empty answer. Measured on GitLab's board, all 33 "Kubernetes" matches
     * disappeared this way.
     */
    const baseKey = board.region ? `${board.source}:${board.region}:${board.token}` : `${board.source}:${board.token}`;
    // A reader that spends its requests on the caller's titles returns a different read for different titles, and the titles written decide which it dates first, so both are part of what it cached.
    const readKey =
      ROLE_SHAPED_READS.has(board.source) && (roles.length || keywords.length)
        ? `${baseKey}:roles=${[...roles].sort().join("|")}:asked=${askedKey}${keywords.length ? `:keywords=${[...keywords].sort().join("|")}` : ""}`
        : baseKey;
    const cacheKey = wantText ? `${readKey}:text` : readKey;
    // A caller that does not need text is still served by an entry that has it:
    // richer than asked for is not wrong, and it saves a second read of the
    // same board.
    const remembered =
      cachedPostings<RawPosting[]>(cacheKey, maxAge) ??
      (wantText ? null : cachedPostings<RawPosting[]>(`${readKey}:text`, maxAge));
    if (remembered) {
      servedFromCache++;
      return { board, postings: remembered, reachable: true };
    }
    // A board that just refused to answer will refuse again, at full timeout.
    // Keyed on the board rather than the read: whether it answered at all does
    // not depend on whether we asked for descriptions.
    if (maxAge > 0 && cachedUnreachable(baseKey)) {
      servedFromCache++;
      return { board, postings: [] as RawPosting[], reachable: false };
    }
    try {
      const read =
        board.source === "lever"
          ? await fetchLever(board.token, roles, fetchText, board.region)
          : await callerRetriesThrottled.run(Boolean(input.onThrottled), () =>
              FETCHERS[board.source](board.token, roles, fetchText, keywords, askedFor),
            );
      const shortBy = read ? partialReads.get(read) : undefined;
      // A caller that goes back for rate-limited boards is told of this one that way; its retry settles whether the board stays partial.
      if (read && throttledReads.has(read) && input.onThrottled) {
        throttled.add(baseKey);
        input.onThrottled(board);
      } else if (shortBy) partlyRead.set(baseKey, shortBy);
      // Checked per record, so one posting with a number where a name belongs cannot throw away its whole board.
      const checked = read && saneRecords(read);
      if (checked?.malformed) malformed += checked.malformed;
      const fetched = checked ? checked.postings : null;
      /**
       * Descriptions are dropped unless a keyword search asked for them.
       *
       * Greenhouse descriptions are fetched so pay can be read out of them, and
       * the fetcher does that as it parses: by the time the postings arrive
       * here `salary` is already set and nothing else reads `text`. Keeping it
       * anyway was 95% of what an expansion retained — GitLab's board cost
       * 3,832KB, of which 3,597KB was description, for 221 postings with no
       * match among them.
       *
       * Only when `wantText` is false. A keyword search matches against the
       * text, so for that reader the descriptions are the point — and the cache
       * key says which of the two an entry is, so the pruned copy can never be
       * served to a search that needed the full one.
       */
      const postings = fetched && !wantText ? fetched.map(({ text: _text, ...rest }) => rest) : fetched;
      // A board that answered is worth keeping. One that could not be read is
      // not: the next caller deserves a real attempt rather than the failure.
      if (postings !== null) {
        // A partial read is not cached, so the next caller gets a real attempt at the whole board rather than the same gap without its warning.
        if (!shortBy) rememberPostings(cacheKey, postings);
        // The board answered, so it is not unreachable — and the failure is
        // recorded against the bare token while this may have stored under
        // `token:text`. Clearing only the key we wrote would leave the older
        // verdict standing over a board that has just demonstrably replied.
        forgetUnreachable(baseKey);
      } else rememberUnreachable(baseKey);
      // null means the board could not be read; [] means it has no openings.
      return { board, postings: postings ?? [], reachable: postings !== null };
    } catch (error) {
      // A board cut off by the caller's deadline was never actually tested. It
      // must not be remembered as unreachable — that memory is sticky for the
      // session and would blacklist a perfectly good board because we ran out
      // of time — and it must not be reported as one either.
      if (isAbortError(error)) {
        unread.add(`${board.source}:${board.token}`);
        input.onUnsettled?.(board, "unread");
        return { board, postings: [] as RawPosting[], reachable: false };
      }
      // Same reasoning as the deadline case, and the same danger: a throttled
      // board must not be remembered as unreachable. That memory is sticky for
      // the session, so one burst of 429s would blacklist a large slice of a
      // working platform for every later call in the same run.
      if (error instanceof RateLimitedError) {
        throttled.add(baseKey);
        input.onThrottled?.(board);
        input.onUnsettled?.(board, "throttled");
        return { board, postings: [] as RawPosting[], reachable: false };
      }
      // A server that failed says nothing about whether the board exists. Both
      // halves of the unreachable treatment are wrong for it: the five-minute
      // memory skips a working board for the rest of a sweep that will not come
      // back to it, and the warning tells the user the token may be wrong or the
      // company private — a claim about the employer inferred from their
      // server's bad minute. A 5xx that outlived its retries, and a network
      // failure that outlived its own, are the same finding as a 429: we did not
      // get to look.
      if (error instanceof TransientError) {
        failed.add(`${board.source}:${board.token}`);
        input.onUnsettled?.(board, "failed");
        log.debug("board fetch failed transiently", { ...board, error: String(error) });
        return { board, postings: [] as RawPosting[], reachable: false };
      }
      // A reader that broke on what the board sent is a gap in the reader too, and must not blacklist the board; a failed connection also throws a TypeError, and is not one.
      const readerBroke =
        error instanceof RangeError || (error instanceof TypeError && !error.cause && !/fetch/i.test(error.message));
      if (error instanceof UnparseableBoardError || readerBroke) {
        unparseable.add(`${board.source}:${board.token}`);
        input.onUnsettled?.(board, "unparseable");
        log.warn("board answered in an unreadable format", { ...board });
        return { board, postings: [] as RawPosting[], reachable: false };
      }
      // A refusal is a fact about this caller, not the board, so a caller keeping a record across runs hears of it as one.
      if (error instanceof BlockedError) input.onUnsettled?.(board, "failed");
      log.debug("board fetch failed", { ...board, error: String(error) });
      rememberUnreachable(baseKey);
      return { board, postings: [] as RawPosting[], reachable: false };
    }
  });

  const throttledBySource = (keys: Set<string>): Record<string, number> | undefined => {
    if (!keys.size) return undefined;
    const counts: Record<string, number> = {};
    for (const key of keys) {
      const source = key.split(":")[0]!;
      counts[source] = (counts[source] ?? 0) + 1;
    }
    return counts;
  };

  const excludes = (input.exclude ?? []).filter((e) => e.trim());
  const boardOfJob = new Map<string, BoardRef>();

  // Zoho's list has no dates — `Date_Opened` is on each detail page. Open those
  // only when a freshness cut needs them: role matches, or the whole board when
  // undated rows would otherwise be dropped. Callers who ask for `include_undated`
  // with no role filter get the Careers list alone (one request).
  await mapLimit(
    perBoard.filter((row) => row.board.source === "zoho" && row.postings.length),
    4,
    async (row) => {
      const titled = roles.length
        ? coreFirst(
            row.postings.filter((p) => titleMatches(p.title, roles)),
            (p) => p.title,
            roles,
            [],
            askedFor,
          )
        : row.postings;
      // Rows the list already dated need no detail page, so the cap is spent only on the rest.
      const undated = titled.filter((p) => !p.posted_at);
      const needDates = roles.length > 0 || !input.include_undated ? undated.slice(0, MAX_ZOHO_DATE_LOOKUPS) : [];
      // Past the cap a posting stays undated, which usually means dropped; said aloud, since a quietly shortened board looks like a board with less on it.
      if (undated.length > needDates.length && needDates.length > 0) {
        warnings.push(
          `${row.board.token}: dated the first ${needDates.length} of ${undated.length} undated matching Zoho postings; ` +
            "the rest are undated. Narrow `roles` to date them all.",
        );
      }
      try {
        await attachZohoDates(needDates);
      } catch (error) {
        if (!isAbortError(error)) throw error;
        // Cut off by the caller's deadline before its dates were known, which is the same gap as a board not read in time.
        unread.add(`${row.board.source}:${row.board.token}`);
        row.postings = [];
        row.reachable = false;
      }
    },
  );

  // Breezy's feed gives only the republish date, so the jobs that match and could still be in the window are dated from their own pages.
  await mapLimit(
    perBoard.filter((row) => row.board.source === "breezy"),
    4,
    async (row) => {
      const unsettled = row.postings.filter(
        (p) => p.apply_url && !p.posted_at && p.republished_at && Date.parse(p.republished_at) >= cutoff,
      );
      // Newest first within each tier, as the tiers are kept in the order given.
      const newest = [...unsettled].sort((a, b) => b.republished_at!.localeCompare(a.republished_at!));
      const wanted = wantedListings(newest, (p) => p.title, roles, keywords, askedFor);
      const toDate = wanted.slice(0, MAX_RIPPLING_DATE_LOOKUPS);
      try {
        const looked = await datesFromDetailPages(toDate, (p) => p.apply_url, ldPostedDate);
        toDate.forEach((posting, i) => {
          posting.posted_at = looked[i]!.date;
          posting.dayResolutionOnly = isDayOnly(looked[i]!.date);
          posting.date_refused = looked[i]!.refused;
          posting.date_skipped = false;
        });
        for (const posting of wanted.slice(toDate.length)) posting.date_skipped = true;
      } catch (error) {
        if (!isAbortError(error)) throw error;
        // Cut off by the caller's deadline before its dates were known, which is the same gap as a board not read in time.
        unread.add(`${row.board.source}:${row.board.token}`);
        row.postings = [];
        row.reachable = false;
      }
    },
  );

  // GoHire's board page keeps listing postings whose stated expiry has passed, so the matching ones are read from their own pages: expired ones are dropped and the rest dated.
  await mapLimit(
    perBoard.filter((row) => row.board.source === "gohire" && row.postings.length),
    4,
    async (row) => {
      const wanted = wantedListings(
        row.postings.filter((p) => p.apply_url && !p.posted_at),
        (p) => p.title,
        roles,
        keywords,
        askedFor,
      ).slice(0, MAX_RIPPLING_DATE_LOOKUPS);
      try {
        const looked = await datesFromDetailPages(wanted, (p) => p.apply_url, goHirePageDate);
        const expired = new Set<RawPosting>();
        wanted.forEach((posting, i) => {
          const date = looked[i]!.date;
          if (date === GOHIRE_EXPIRED) expired.add(posting);
          else {
            posting.posted_at = date;
            posting.dayResolutionOnly = isDayOnly(date);
          }
        });
        if (expired.size) row.postings = row.postings.filter((p) => !expired.has(p));
      } catch (error) {
        if (!isAbortError(error)) throw error;
      }
    },
  );

  const jobs: Job[] = [];
  const boardStats: ExpandBoardsResult["meta"]["boards"] = [];
  /** What each board says it is called, where its payload names the employer rather than echoing the token. */
  const statedNames = new Map<string, string>();
  let seen = 0;

  const invalidDates = perBoard.flatMap((row) => row.postings).filter((posting) => posting.date_invalid).length;
  if (invalidDates) {
    warnings.push(
      `${invalidDates} posting(s) state a date that could not be read, so they are treated as undated; the rest of each board was kept.`,
    );
  }
  if (malformed) {
    warnings.push(
      `Skipped ${malformed} malformed posting record(s) whose title or link was not text; the rest of each board was kept.`,
    );
  }
  for (const { board, postings, reachable } of perBoard) {
    seen += postings.length;
    let fresh = 0;
    if (STATES_EMPLOYER.has(board.source)) {
      const company = postings.find((p) => p.company.trim())?.company.trim();
      if (company && !nameIsToken(company, board.token)) statedNames.set(`${board.source}:${board.token}`, company);
    }

    for (const posting of postings) {
      if (!posting.apply_url || !posting.title) continue;
      let dayTooCoarse = false;
      const stamp = posting.posted_at ? Date.parse(posting.posted_at) : Number.NaN;
      const undated = Number.isNaN(stamp);
      // Republished before the window opened means first posted before it too, so no page read is needed to rule it out.
      if (undated && posting.republished_at && Date.parse(posting.republished_at) < cutoff) continue;

      // An undated posting cannot be called fresh, but it can be offered as
      // undated. Anything genuinely outside the window still goes.
      //
      // Kept by default. Twenty-six of the fifty-four sources publish no
      // timestamp at all, so excluding them silently drops whole platforms —
      // iCIMS, Dayforce, Avature, Gusto, TriNet — from every search, and the
      // caller is never told those openings existed. They come back with
      // posted_at null and low confidence, and the report keeps them in their
      // own collapsed section, so nothing here claims a date it does not have.
      // A Workday posting the list leaves undated still gets its detail page read later, so the strict decision waits for that.
      if (undated && input.include_undated === false && board.source !== "workday") {
        if (posting.date_refused || posting.date_skipped) {
          const wanted =
            (!roles.length && !keywords.length) ||
            (roles.length > 0 && titleMatches(posting.title, roles)) ||
            (keywords.length > 0 && mentionsAny(posting, keywords));
          // Counted only when the date was all that kept it out, so an excluded or wrong-arrangement posting is never reported as lost to the date limit.
          const lowered = `${posting.title} ${boardCompany(posting.company, board)} ${posting.snippet}`.toLowerCase();
          const excluded = excludes.some((term) => lowered.includes(term.toLowerCase()));
          const remote = remoteForWorkplace(
            posting.workplace ?? classifyWorkplace(null, `${posting.location} ${posting.title}`),
            posting.remote ?? /remote/i.test(`${posting.location} ${posting.title}`),
          );
          const wrongPlace = (input.remote === false && remote) || (input.remote === true && !remote);
          if (wanted && !excluded && !wrongPlace) unreadDatesDropped[posting.date_refused ? "refused" : "skipped"]++;
        }
        continue;
      }
      if (!undated) {
        if (stamp < cutoff) continue;
        // A timestamp ahead of now is a broken feed, not a very fresh job. An
        // hour of slack absorbs clock and timezone drift between systems.
        //
        // Day-resolution boards need a wider allowance: the board states a
        // calendar day in the employer's own timezone and we materialize it at
        // 00:00Z. A recruiter east of UTC posting on their morning stamps a day
        // UTC has not reached yet — up to UTC+14 — so the hour of slack would
        // discard a genuinely same-day posting exactly when it is freshest.
        const futureSlack = posting.dayResolutionOnly ? MAX_DAY_RESOLUTION_SKEW_MS : 3_600_000;
        if (stamp > now + futureSlack) continue;
        // A bare day cannot show it falls inside a window shorter than a day, the rule verify_jobs and the report apply.
        dayTooCoarse = Boolean(posting.dayResolutionOnly) && freshnessHours < 24;
        if (!dayTooCoarse) fresh++;
      }

      // Roles match titles; keywords match the text as well. Either is enough.
      if (roles.length || keywords.length) {
        const byRole = roles.length > 0 && titleMatches(posting.title, roles);
        const byKeyword = keywords.length > 0 && mentionsAny(posting, keywords);
        if (!byRole && !byKeyword) continue;
      }
      // Matched against the name the caller will see, so an employer the catalog names is excluded by that name.
      const company = boardCompany(posting.company, board);
      const haystack = `${posting.title} ${company} ${posting.snippet}`.toLowerCase();
      if (excludes.some((term) => haystack.includes(term.toLowerCase()))) continue;
      // Only a posting that states another country is left out; place names are too loose to exclude on anything less.
      if (judgePlace?.(posting.location, Boolean(posting.remote)) === "abroad") {
        abroadCut++;
        continue;
      }
      // A platform that states the arrangement is believed; otherwise the
      // location and title are read, and silence stays silent.
      const workplace = posting.workplace ?? classifyWorkplace(null, `${posting.location} ${posting.title}`);
      const remote = remoteForWorkplace(
        workplace,
        posting.remote ?? /remote/i.test(`${posting.location} ${posting.title}`),
      );
      // `remote` reads both ways. It used to only exclude: `true` was the
      // default and did nothing, so a caller who wanted remote work had no way
      // to say so and had to filter the results themselves.
      // Workday states the arrangement only in its detail response, so filter it after enrichment.
      if (board.source !== "workday") {
        if (input.remote === false && remote) continue;
        if (input.remote === true && !remote) continue;
      }

      // The board a posting came from, remembered by apply_url.
      //
      // The salary lookup used to re-derive this from the URL, which works only
      // while the URL is the platform's. 42 of 332 postings in one report point
      // at the employer's own domain instead — fglife.com/...?gh_jid=...,
      // plata.careers, sentinelone.com — and every one of them lost its pay,
      // because a board that cannot be named cannot be asked. We already know
      // the board here: it is the one we just read.
      if (dayTooCoarse) {
        dayOnlyCut++;
        continue;
      }
      boardOfJob.set(posting.apply_url, board);
      const resultJob: Job = {
        id: jobId(posting.apply_url),
        title: posting.title,
        company,
        location: posting.location,
        remote,
        workplace,
        // Never in the future, which a day-resolution stamp can be, and a day stays a day: a time of day nobody stated would read as an age in minutes.
        // A day written with this computer's offset (Workday's "Posted Today") keeps the day it names rather than UTC's.
        posted_at: undated
          ? null
          : posting.dayResolutionOnly && /[+-]\d{2}:\d{2}$/.test(posting.posted_at ?? "")
            ? posting.posted_at!.slice(0, 10)
            : new Date(Math.min(stamp, now)).toISOString().slice(0, posting.dayResolutionOnly ? 10 : undefined),
        // Straight from the ATS — but only "high" when the ATS gave a real
        // timestamp. Workday says "Posted 2 Days Ago", which cannot support an
        // hours-old claim, and an undated posting supports none at all.
        freshness_confidence: undated ? "low" : posting.dayResolutionOnly ? "medium" : "high",
        source: board.source,
        apply_url: posting.apply_url,
        snippet: posting.snippet,
        // Prefer what the platform states outright; fall back to reading the text.
        salary: posting.salary || extractSalary(posting.snippet) || null,
      };
      boardForJob.set(resultJob, board);
      if (undated && posting.date_refused) dateRefused.add(resultJob.apply_url);
      if (undated && posting.date_skipped) dateSkipped.add(resultJob.apply_url);
      jobs.push(resultJob);
    }
    boardStats.push({ source: board.source, token: board.token, postings: postings.length, fresh, reachable });
  }

  // A board that answered is remembered under the name it states, if any; boards only, never postings.
  recordLearnedBoards(
    boardStats
      .filter((b) => b.reachable)
      .map((b) => {
        const stated = statedNames.get(`${b.source}:${b.token}`);
        return stated
          ? { source: b.source, token: b.token, name: stated, nameFromBoard: true }
          : { source: b.source, token: b.token, name: companyFromToken(b.token) };
      }),
  );

  const gap = (warning: string) => {
    warnings.push(warning);
    input.onGap?.(warning);
  };
  // "We could not read this board" and "this company has no openings" are very
  // different facts for a caller, and collapsing them hides broken expansions.
  const unreachable = boardStats.filter(
    (b) =>
      !b.reachable &&
      !unread.has(`${b.source}:${b.token}`) &&
      !throttled.has(`${b.source}:${b.token}`) &&
      !failed.has(`${b.source}:${b.token}`) &&
      !unparseable.has(`${b.source}:${b.token}`),
  );
  if (unreachable.length) {
    gap(
      `${unreachable.length} board(s) could not be read — the token may be wrong, or the board may not be public: ${unreachable.map((b) => b.token).join(", ")}.`,
    );
  }
  // Ours, not theirs. A board we ran out of time for is a gap in this run's
  // coverage, and saying "could not be read" about it would send the caller
  // looking for a broken token that is not broken.
  if (unread.size) {
    gap(
      `${unread.size} board(s) were not read before the time budget ran out. That is a gap in this run, not a ` +
        "problem with those boards — raise the budget, or narrow the slice, to reach them.",
    );
  }
  // Also ours. Naming the platform matters more than naming the boards: a
  // throttle is per-host, so the fix is to slow down or split the sweep, not to
  // go looking at individual tokens.
  if (throttled.size && !input.onThrottled) {
    const platforms = [...new Set([...throttled].map((k) => k.split(":")[0]))].sort();
    gap(
      `${throttled.size} board(s) were rate-limited (HTTP 429) by ${platforms.join(", ")} and could not be read. ` +
        "Those boards are fine — this run asked too fast. Their postings are missing from these results; " +
        "sweep that platform in smaller batches, or retry after a pause, before treating this as its full contents.",
    );
  }
  if (failed.size) {
    const platforms = [...new Set([...failed].map((k) => k.split(":")[0]))].sort();
    gap(
      `${failed.size} board(s) could not be read because ${platforms.join(", ")} returned a server error (5xx) ` +
        "after every retry. Nothing is known about those boards either way — they are not missing or private, " +
        "and their postings are absent from these results. Retry them before treating this as the full contents.",
    );
  }
  if (partlyRead.size) {
    gap(
      `${partlyRead.size} board(s) were read only in part, so postings or dates on them are missing here: ` +
        `${[...partlyRead].map(([key, why]) => `${key} (${why})`).join("; ")}.`,
    );
  }
  if (unparseable.size) {
    const platforms = [...new Set([...unparseable].map((k) => k.split(":")[0]))].sort();
    gap(
      `${unparseable.size} board(s) on ${platforms.join(", ")} answered, but in a page format this version could not parse: ` +
        `${[...unparseable].map((k) => k.split(":").slice(1).join(":")).join(", ")}. That is a gap in this reader, not an empty board; their postings are missing here.`,
    );
  }
  const empties = boardStats.filter((b) => b.reachable && b.postings === 0);
  if (empties.length) {
    warnings.push(
      `${empties.length} board(s) are open but list no postings: ${empties.map((b) => b.token).join(", ")}.`,
    );
  }

  // A Workday posting's real date and arrangement are on its own page, so one must not stand in for others until each has been read.
  const groupLater = (job: Job) => job.source === "workday";
  const group = input.group_requisitions === false ? dedupeExact : dedupe;
  const unique = [...group(jobs.filter((job) => !groupLater(job))), ...dedupeExact(jobs.filter(groupLater))];
  const collapsed = jobs.length - unique.length;
  if (collapsed > 0) {
    warnings.push(`Collapsed ${collapsed} duplicate posting(s) of the same role.`);
  }

  // A role repeated across dozens of cities is one opening advertised widely,
  // and left alone it crowds real employers out of any capped answer. Said
  // out loud rather than done quietly: the rows are gone from the results.
  const spreadWarning = (spread: ReturnType<typeof collapseLocationSpread>) => {
    if (!spread.collapsed) return;
    warnings.push(
      `Collapsed ${spread.collapsed} posting(s) of ${spread.roles.length} role(s) advertised in more ` +
        `than ${LOCATION_SPREAD_MAX} locations each, to one row apiece: ${spread.roles.slice(0, 3).join("; ")}` +
        `${spread.roles.length > 3 ? ", …" : ""}. Name the company in companies to see every location.`,
    );
  };
  const spread = collapseLocationSpread(
    unique.filter((job) => !groupLater(job)),
    undefined,
    input.companies ?? [],
  );
  spreadWarning(spread);

  const kept = [...spread.jobs, ...unique.filter(groupLater)];
  // Read toward the limit closest titles first, newest within each, so newer widened matches cannot crowd the caller's own title out; what is returned is sorted newest first again below.
  const queried = queryRoles(roles, askedFor);
  const tierOf = new Map(kept.map((job) => [job, roles.length ? titleTier(job.title, roles, askedFor, queried) : 0]));
  kept.sort((a, b) => tierOf.get(a)! - tierOf.get(b)! || newestFirst(a, b, (job) => listedAt(job, now)));
  // The board pass's own window, checked again once Workday detail pages have replaced a list's "Posted Today" with a real date.
  const inWindow = (job: Job): boolean => {
    const stamp = job.posted_at ? postedMoment(job.posted_at) : Number.NaN;
    if (Number.isNaN(stamp)) return input.include_undated !== false;
    // The board pass's own rule: a day with no time cannot show a posting went up within a window shorter than a day.
    if (isDayOnly(job.posted_at) && freshnessHours < 24) return false;
    return stamp >= cutoff && stamp <= now + MAX_DAY_RESOLUTION_SKEW_MS;
  };
  let returned: Job[] = [];
  let candidatesRead = 0;
  let excludedByWorkplace = 0;
  // Workday postings left out of a remote filter on the list's guess alone, because their own detail could not be read.
  const uncheckedWorkplace: string[] = [];
  let excludedByDate = 0;
  let workdayAttempts = 0;
  let uncheckedWorkday = 0;
  let estimatedWorkday = 0;
  // A remote filter bounds detail requests across all boards, including unlimited-result calls; without one every returned Workday posting is sharpened.
  const workdayAttemptLimit = input.remote === undefined ? Number.POSITIVE_INFINITY : Math.min(50, limit * 5);
  // Refilled after detail filtering, so a candidate the detail page rules out never costs a result slot.
  while (candidatesRead < kept.length && returned.length < limit) {
    const batch: Job[] = [];
    const batchSize = Math.min(50, limit - returned.length);
    while (candidatesRead < kept.length && batch.length < batchSize) {
      const job = kept[candidatesRead++]!;
      if (job.source === "workday") {
        if (workdayAttempts >= workdayAttemptLimit) {
          uncheckedWorkday++;
          // A candidate nobody checked is a gap in that board's read, so the board is reported as read in part rather than complete.
          const board = boardForJob.get(job);
          if (board) {
            const key = `${board.source}:${board.token}`;
            const why = "detail budget reached before every matching posting was checked";
            const before = partlyRead.get(key);
            if (!before?.includes(why)) partlyRead.set(key, before ? `${before}; ${why}` : why);
          }
          continue;
        }
        workdayAttempts++;
      }
      batch.push(job);
    }
    const { dated, read } = await sharpenWorkdayPostings(batch);
    for (const job of batch) {
      // A list's "Posted Today" is counted from this computer's clock, which can be a day off the employer's; without the detail page's own day it is an estimate, and says so.
      if (job.source === "workday" && !dated.has(job) && job.posted_at && job.freshness_confidence !== "low") {
        job.freshness_confidence = "low";
        estimatedWorkday++;
      }
      // A date the board gave already passed the window; only one its detail page replaced needs checking again, and a strict caller loses one neither page dated.
      const outOfWindow =
        job.source === "workday"
          ? dated.has(job)
            ? !inWindow(job)
            : !job.posted_at && input.include_undated === false
          : !inWindow(job);
      if (outOfWindow) excludedByDate++;
      // A Workday posting's own page may name the country its list left out.
      else if (job.source === "workday" && judgePlace?.(job.location, job.remote) === "abroad") abroadCut++;
      else if (input.remote !== undefined && job.remote !== input.remote) {
        if (job.source === "workday" && !read.has(job)) uncheckedWorkplace.push(job.apply_url);
        else excludedByWorkplace++;
      } else returned.push(job);
    }
    // Grouped inside the loop, so a slot freed by grouping is refilled.
    if (returned.some(groupLater)) returned = group(returned);
  }
  if (returned.some(groupLater)) {
    const settled = collapseLocationSpread(returned, undefined, input.companies ?? []);
    spreadWarning(settled);
    returned = settled.jobs;
  }
  returned.sort(newestFirst);
  if (uncheckedWorkday) {
    warnings.push(
      `Workday detail budget reached (${workdayAttempts} attempts): skipped ${uncheckedWorkday} candidate(s) ` +
        "whose workplace classification was not checked. Split the Workday boards across calls or narrow roles to check them.",
    );
  }
  if (estimatedWorkday) {
    warnings.push(
      `${estimatedWorkday} Workday posting(s) keep only the list's relative date ("Posted Today", "Posted 2 Days Ago") because their own page could not be read. ` +
        "That day is counted from this computer's clock and can be one off the employer's, so they are marked low confidence.",
    );
  }
  if (excludedByWorkplace) {
    warnings.push(
      `Excluded ${excludedByWorkplace} posting(s) after detail enrichment clarified their workplace classification.`,
    );
  }
  if (uncheckedWorkplace.length) {
    warnings.push(
      `Left out ${uncheckedWorkplace.length} Workday posting(s) whose own page could not be read, so whether they are remote is unknown; ` +
        `pass them to verify_jobs later to check: ${uncheckedWorkplace.slice(0, 5).join(", ")}${uncheckedWorkplace.length > 5 ? ", …" : ""}.`,
    );
  }
  if (excludedByDate) {
    warnings.push(`Excluded ${excludedByDate} posting(s) whose detail page dated them outside the requested window.`);
  }
  if (!input.defer_salary && returned.length) {
    await attachSalaries(returned, boardOfJob);
  }
  log.info("expanded boards", { boards: boards.length, seen, fresh: jobs.length });

  const refusedDates = returned.filter((job) => !job.posted_at && dateRefused.has(job.apply_url));
  const skippedDates = returned.filter((job) => !job.posted_at && dateSkipped.has(job.apply_url));
  const undatedCount = returned.filter((job) => !job.posted_at).length - refusedDates.length - skippedDates.length;
  if (skippedDates.length) {
    const platforms = [...new Set(skippedDates.map((job) => job.source))].sort();
    warnings.push(
      `${skippedDates.length} posting(s) on ${platforms.join(", ")} are undated because the reader's per-board limit of ${MAX_RIPPLING_DATE_LOOKUPS} date lookups ran out before their page was read. ` +
        "Narrow roles further, or run verify_jobs on the ones you want. Do not describe them as new.",
    );
  }
  if (abroadCut) {
    warnings.push(`Left out ${abroadCut} posting(s) stated to be in another country than "${input.location?.trim()}".`);
  }
  if (dayOnlyCut) {
    warnings.push(
      `Left out ${dayOnlyCut} matching posting(s) dated only to the day, which cannot show they are inside the ${freshnessHours}-hour window; pass freshness_hours: 24 or more to see them.`,
    );
  }
  if (unreadDatesDropped.refused || unreadDatesDropped.skipped) {
    const total = unreadDatesDropped.refused + unreadDatesDropped.skipped;
    warnings.push(
      `${total} matching posting(s) were left out because include_undated is false and their date could not be read here ` +
        `(${unreadDatesDropped.refused} refused by the host, ${unreadDatesDropped.skipped} past the per-board date lookup limit). They may be new; pass include_undated: true to see them.`,
    );
  }
  if (refusedDates.length) {
    const platforms = [...new Set(refusedDates.map((job) => job.source))].sort();
    warnings.push(
      `${refusedDates.length} posting(s) on ${platforms.join(", ")} are undated because the page that states their date refused this network (HTTP 403, 429 or a challenge). ` +
        "The employer may well publish a date; this run could not read it. Do not describe them as new, and do not treat the refusal as a change on that platform.",
    );
  }
  if (undatedCount) {
    warnings.push(
      `${undatedCount} posting(s) carry no date from their platform. They are listed on their boards, ` +
        `but nothing is known about when they went up and some may have expired — run verify_jobs before recommending one, and do not describe them as new.`,
    );
  }

  if (!returned.length) {
    // Only boards that answered can support "nothing matched"; the rest are a gap, already named above.
    const answered = boardStats.filter((b) => b.reachable).length;
    warnings.push(
      answered === boards.length
        ? `No postings on those ${boards.length} board(s) matched the requested freshness, role, and remote filters.`
        : answered
          ? `No postings matched on the ${answered} of ${boards.length} board(s) that answered; the other ${boards.length - answered} were not read, so this says nothing about them.`
          : `None of the ${boards.length} board(s) could be read, so this is not evidence that they have no matching postings.`,
    );
  }

  // A short answer must never look like a complete one. A positive `limit`
  // leaves candidates unread and there is no offset — `jobs` alone cannot tell
  // that apart from having found everything. In the 2026-08-26 validation run
  // one call returned 200 of 660 matches, silently, and the 30% shortfall was
  // only caught by re-reading the same boards in smaller batches.
  if (candidatesRead < kept.length) {
    warnings.push(
      `Truncated: ${unique.length} postings matched but only ${returned.length} were returned ` +
        `(limit ${limit}). The rest are not visible to this call — there is no offset to page ` +
        "with, so split the boards across several calls, or narrow roles or freshness_hours.",
    );
  }

  return {
    jobs: returned,
    warnings,
    meta: {
      boards: boardStats,
      ...(partlyRead.size
        ? {
            boards_partial: [...partlyRead].map(([key, reason]) => {
              const [source, ...rest] = key.split(":");
              return { source: source as BoardSource, token: rest.join(":"), reason };
            }),
          }
        : {}),
      ...(roles.length ? { roles_matched: roles } : {}),
      boards_cached: servedFromCache || undefined,
      boards_throttled: throttledBySource(throttled),
      ...(rejected.length ? { boards_rejected: rejected } : {}),
      boards_expanded: boards.length,
      postings_seen: seen,
      fresh: unique.length,
      returned: returned.length,
      elapsed_ms: Date.now() - started,
    },
  };
}

/**
 * Reads pay for jobs that already passed every filter.
 *
 * Ashby states compensation as a field; the others bury it in the description,
 * where the extractor is deliberately strict — a "$30M Series A" in a company
 * blurb must not be reported as a salary.
 */
/** A string field as text, or "" when a feed put something else there. */
function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Coerces each posting's text fields so string methods are safe downstream, and drops records whose title or link is not text. */
function saneRecords(postings: RawPosting[]): { postings: RawPosting[]; malformed: number } {
  const kept: RawPosting[] = [];
  let malformed = 0;
  for (const posting of postings as unknown[]) {
    const raw = rec(posting) as Partial<Record<keyof RawPosting, unknown>>;
    // An empty title is an ordinary gap the filter below skips; a title that is not text at all is a broken record.
    if (typeof raw.title !== "string" || typeof raw.apply_url !== "string") {
      malformed++;
      continue;
    }
    const title = raw.title;
    const applyUrl = raw.apply_url;
    kept.push({
      ...(posting as RawPosting),
      title,
      apply_url: applyUrl,
      company: str(raw.company),
      location: str(raw.location),
      snippet: str(raw.snippet),
      posted_at: typeof raw.posted_at === "string" ? raw.posted_at : null,
      ...(raw.salary === undefined ? {} : { salary: typeof raw.salary === "string" ? raw.salary : null }),
    });
  }
  return { postings: kept, malformed };
}

const DAY_MS = 86_400_000;

/** When a posting went up, for choosing what to read next: a Workday list says only how many days ago, counted on this computer's calendar, so it counts back from now and its place does not depend on the hour. */
function listedAt(job: Job, now: number): number {
  const stamp = job.posted_at ? Date.parse(job.posted_at) : Number.NaN;
  if (job.source !== "workday" || !isDayOnly(job.posted_at)) return stamp;
  const [year, month, day] = job.posted_at!.split("-").map(Number) as [number, number, number];
  const today = new Date(now);
  const daysAgo = Math.round(
    (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(year, month - 1, day)) / DAY_MS,
  );
  return now - daysAgo * DAY_MS;
}

/** Newest first, with undated postings after every dated one instead of wherever NaN arithmetic leaves them. */
function newestFirst(a: Job, b: Job, stampOf = (job: Job) => (job.posted_at ? Date.parse(job.posted_at) : Number.NaN)) {
  const [at, bt] = [stampOf(a), stampOf(b)];
  if (Number.isNaN(at) || Number.isNaN(bt)) return Number.isNaN(at) ? (Number.isNaN(bt) ? 0 : 1) : -1;
  return bt - at;
}

/**
 * Replaces Workday's relative posting date with the exact one.
 *
 * Workday's board listing dates a posting only as "Posted Today", "Posted 5
 * Days Ago" or "Posted 30+ Days Ago". The first two are approximations — the
 * third cannot be resolved at all and leaves the posting undated. Its *detail*
 * endpoint states a real `startDate`, so a posting that has already survived
 * filtering is worth one request to date properly.
 *
 * Done here rather than during the board read because it costs a request per
 * posting: the survivors are few, the whole board is not.
 */
async function sharpenWorkdayPostings(jobs: Job[]): Promise<{ dated: Set<Job>; read: Set<Job> }> {
  const dated = new Set<Job>();
  // The postings whose detail answered, so one whose arrangement was never checked is not reported as clarified.
  const read = new Set<Job>();
  const workday = jobs.filter((job) => job.source === "workday" && job.apply_url);
  if (!workday.length) return { dated, read };

  await mapLimit(workday, 5, async (job) => {
    try {
      const detail = workdayDetailUrl(job.apply_url);
      if (!detail) return;
      const response = await httpFetch(detail, {
        timeoutMs: 15_000,
        retries: 0,
        headers: { accept: "application/json" },
      });
      if (!response.ok) return;
      const info = rec(rec(await response.json()).jobPostingInfo);
      read.add(job);
      if (info.startDate) {
        const exact = new Date(`${text(info.startDate).slice(0, 10)}T00:00:00Z`);
        // Workday states this in the tenant's own timezone, so "today" there can
        // read as tomorrow in UTC. A day's grace absorbs that; anything further
        // ahead is a future go-live date rather than a publish date, and taking
        // it would make a posting look newer than it is.
        const tomorrow = Date.now() + 36 * 3_600_000;
        if (Number.isFinite(exact.getTime()) && exact.getTime() <= tomorrow) {
          // A calendar day, not a timestamp, so it is kept as one and never called high confidence.
          job.posted_at = new Date(Math.min(exact.getTime(), Date.now())).toISOString().slice(0, 10);
          dated.add(job);
          job.freshness_confidence = "medium";
        }
      }
      if (typeof info.remoteType === "string" && info.remoteType) {
        // Workday states this outright — "Hybrid" on Cisco's supply-chain role
        // — and it was being flattened into a boolean, so hybrid was
        // indistinguishable from five days in the office.
        job.workplace = classifyWorkplace(info.remoteType, job.location);
        job.remote = remoteForWorkplace(job.workplace, job.remote);
      }

      // "2 Locations" is Workday's placeholder for a posting with several
      // offices. It names no place, so the card carried no location and no
      // flag — while this same response gives the primary office outright.
      const stated = typeof info.location === "string" ? info.location.trim() : "";
      if (stated && /^\d+\s+locations?$/i.test(job.location.trim())) {
        job.location = stated;
      }

      // Where the location still resolves to no country, the requisition names
      // one as an ISO code. That is a flag for every country at once, rather
      // than a gazetteer entry per city.
      const named = countryFromAlpha2(text(rec(rec(info.jobRequisitionLocation).country).alpha2Code));
      // The requisition's own country also outranks a guess, so "Pune, IN" stays in India rather than Indiana.
      if (named && job.location && parseLocation(job.location).country !== named) {
        job.location = `${job.location}, ${named}`;
      }
      // Pay, from the response already in hand.
      //
      // Workday has no pay field: employers write it into the description, and
      // that description arrives in this same request. attachSalaries never
      // covered Workday, so every Workday posting came back with salary null
      // however plainly it stated one — Modivcare's SDET II says
      // "Salary: $81,000-$115,000" and reported nothing.
      //
      // Read here rather than in attachSalaries because there is no second
      // request to pay for: the date lookup already fetched it.
      if (typeof info.jobDescription === "string") {
        const description = plainText(info.jobDescription);
        if (!job.salary) job.salary = extractSalary(description) || null;
        fillSnippet(job, description);
      }
    } catch {
      // The relative date already in place is good enough to fall back on.
    }
  });
  return { dated, read };
}

/**
 * The employer a posting names in its own description.
 *
 * Only for boards that publish no employer at all. ADP addresses a board by a
 * GUID and returns no name, no URL and no email domain anywhere in its API —
 * `organizationalUnits`, `links` and `postingInstructions` all come back empty
 * — so 38 cards on one report read "Employer not named". The description is the
 * one place the company appears, because the employer wrote it there.
 *
 * Reading a name someone wrote is not the same as inventing one, but it is
 * still prose, so two things keep it honest: the name must sit in a phrase that
 * is about the employer rather than anywhere capitalised, and it must appear at
 * least twice in the description. A company names itself more than once; a
 * customer, a certification or a city mentioned in passing does not.
 */
// `(AC)` after a name is the employer abbreviating itself, not the end of the
// sentence, so it is stepped over rather than treated as a full stop.
const NAME = "([A-Z][\\w&.'’-]*(?:\\s+[A-Z][\\w&.'’-]*){0,4})(?:\\s*\\([A-Z]{2,6}\\))?";
const EMPLOYER_PHRASES = [
  new RegExp(`^\\s*${NAME}\\s+(?:is|has|seeks|provides|designs|makes)\\b`),
  new RegExp(`\\b(?:Join|About|Why)\\s+${NAME}\\b`),
  new RegExp(`\\bAt\\s+${NAME},`),
  new RegExp(`\\b${NAME}\\s+(?:is\\s+(?:seeking|looking|hiring|a|an|the)|seeks|has an? )\\b`),
];

/**
 * Words a company name never starts or ends with.
 *
 * Trimmed from the front rather than used to reject the whole match: postings
 * open with "Summary Core Molding Technologies is seeking…" and "About the Role
 * Diodes Incorporated seeks…", where the name is real and simply has a heading
 * in front of it.
 */
const NOT_A_NAME =
  /^(?:the|we|our|this|job|role|position|summary|location|who|what|why|about|join|overview|description|responsibilities|qualifications|us|you|are)$/i;

export function employerFromDescription(description: string | null | undefined): string {
  const prose = (description ?? "").replace(/\s+/g, " ").trim();
  if (!prose) return "";
  for (const pattern of EMPLOYER_PHRASES) {
    const found = prose
      .match(pattern)?.[1]
      ?.replace(/[.,'’]+$/, "")
      .trim();
    if (!found || found.length < 3) continue;
    const words = found.split(/\s+/);
    while (words.length && NOT_A_NAME.test(words[0]!)) words.shift();
    while (words.length && NOT_A_NAME.test(words[words.length - 1]!)) words.pop();
    if (!words.length) continue;
    const name = words.join(" ");
    if (name.length < 3) continue;
    // Said once, it could be anyone's name. Said twice, it is the employer's.
    const mentions = prose.split(name).length - 1;
    if (mentions >= 2) return name;
  }
  return "";
}

/**
 * Keep a description we have already paid for.
 *
 * Workday and SmartRecruiters publish no description in their board listings,
 * so 532 of 920 cards on one report carried no snippet — while the pay lookup
 * was fetching each of those postings, reading the salary out of the
 * description and dropping the rest on the floor. The text is in hand; keeping
 * the opening of it costs nothing.
 */
function fillSnippet(job: Job, text: string): void {
  if (job.snippet && job.snippet.trim()) return;
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned) job.snippet = cleaned.slice(0, 300);
}

/** A copy of a job that attachSalaries can still trace to the board it was read from. */
export function enrichableCopy(job: Job): Job {
  const copy = { ...job };
  const board = boardForJob.get(job);
  if (board) boardForJob.set(copy, board);
  return copy;
}

export async function attachSalaries(jobs: Job[], boardOfJob?: Map<string, BoardRef>): Promise<void> {
  await mapLimit(jobs, 5, async (job) => {
    // A cancelled or expired scope schedules nothing more.
    if (currentDeadline()?.aborted) return;
    // Pay is the usual reason to open a posting, but not the only one: an ADP
    // board names no employer at all, and the description is where the company
    // names itself. A posting that already has its pay and its company is left
    // alone, so this costs nothing extra for every other platform.
    if (job.salary && job.company) return;
    try {
      // The board we actually read, where it is known, falling back to the URL.
      //
      // The token must not come from the company's display name: they are
      // frequently different — Lever's API is served at "novara" while the
      // board calls the company "Novara" — and a mismatch 404s into the catch
      // below, losing pay silently. But the URL is not reliable either, because
      // employers front their board on their own domain, so the board we just
      // expanded is the better answer whenever we have it.
      const token =
        boardOfJob?.get(job.apply_url)?.token ?? boardForJob.get(job)?.token ?? boardFromUrl(job.apply_url)?.token;
      if (!token) return;
      if (job.source === "adp") {
        // ADP's list carries no description; its detail does, and that is the
        // only place the employer appears.
        const cid = job.apply_url.match(/[?&]cid=([^&]+)/)?.[1];
        const jobId = job.apply_url.match(/[?&]jobId=([^&]+)/)?.[1];
        if (!cid || !jobId) return;
        const payload = await cachedJson<{ requisitionDescription?: string }>(
          `https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions/${encodeURIComponent(jobId)}?cid=${encodeURIComponent(cid)}`,
          { timeoutMs: 15_000, retries: 0 },
        );
        const description = plainText(text(payload?.requisitionDescription));
        if (!job.company) job.company = employerFromDescription(description);
        if (!job.salary) job.salary = extractSalary(description) || null;
        fillSnippet(job, description);
        return;
      }

      if (job.source === "ashby") {
        const payload = await cachedJson<{ jobs?: unknown }>(
          `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`,
          { timeoutMs: 15_000, retries: 0 },
        );
        // Only the same opening's own record: a title match gave a Boston role the pay a Seattle role with that title stated.
        const posting = rec(
          records(payload?.jobs).find((p) => p.jobUrl === job.apply_url || p.applyUrl === job.apply_url),
        );
        job.salary = ashbyPay(posting);
        return;
      }

      if (job.source === "lever") {
        const postings = await cachedJson<unknown>(
          `https://${leverApiHost(job.apply_url)}/v0/postings/${encodeURIComponent(token)}?mode=json`,
          { timeoutMs: 15_000, retries: 0 },
        );
        if (!postings) return;
        const posting = records(postings).find((p) => p.hostedUrl === job.apply_url);
        // Shared with verify_jobs, so the two never disagree about a Lever posting's pay.
        job.salary = leverPay(rec(posting));
        return;
      }

      if (job.source === "ultipro") {
        // UltiPro states pay in the opportunity detail page, which is already
        // this job's apply_url, as an embedded PayRange object. The board's
        // search results carry no pay at all, so without this every UltiPro
        // posting reported none — on a platform that states it for about half.
        const r = await httpFetch(job.apply_url, { timeoutMs: 15_000, retries: 0 });
        if (!r.ok) return;
        const html = (await r.text()).slice(0, 400_000);
        const range = html.match(
          /"PayRange"\s*:\s*\{[^}]*"PayRangeMinimum"\s*:\s*([\d.]+|null)[^}]*"PayRangeMaximum"\s*:\s*([\d.]+|null)/,
        );
        const currency = html.match(/"PayRangeCurrencyCode"\s*:\s*"([A-Z]{3})"/)?.[1] ?? "USD";
        if (range && range[1] !== "null" && range[2] !== "null") {
          const symbol = currency === "USD" ? "$" : `${currency} `;
          const min = Number(range[1]);
          const max = Number(range[2]);
          if (Number.isFinite(min) && Number.isFinite(max) && min > 0) {
            job.salary = `${symbol}${min.toLocaleString("en-US")} - ${symbol}${max.toLocaleString("en-US")}`;
            return;
          }
        }
        job.salary = extractSalary(html.replace(/<[^>]+>/g, " ")) || null;
        return;
      }

      // SmartRecruiters keeps pay in the posting's own sections — usually
      // "Additional Information", sometimes the description — and the posting
      // API serves them. It was simply never asked: attachSalaries covered
      // Ashby, Lever, UltiPro and Greenhouse, so every SmartRecruiters posting
      // reported no pay however plainly it stated one. Four of the nine misses
      // in a 332-posting audit were this.
      if (job.source === "smartrecruiters") {
        const id = job.apply_url.match(/\/(\d{6,})(?:[/?#]|$)/)?.[1];
        if (!id) return;
        const r = await httpFetch(
          `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings/${id}`,
          { timeoutMs: 15_000, retries: 0 },
        );
        if (!r.ok) return;
        const sections = rec(rec(rec(await r.json()).jobAd).sections);
        const allSections = Object.values(sections)
          .map((section) => `${text(rec(section).title)} ${text(rec(section).text)}`)
          .join(" ");
        const description = plainText(allSections);
        job.salary = extractSalary(description) || null;
        // Preview the canonical job-description body; keep all sections for salary extraction.
        const jobDescription = plainText(text(rec(sections.jobDescription).text));
        const sectionBodies = Object.values(sections)
          .map((section) => text(rec(section).text))
          .join(" ");
        fillSnippet(job, jobDescription || plainText(sectionBodies));
        return;
      }

      // Paylocity states pay only on the posting's own page, and only at the
      // very bottom, under the heading "Salary Description". Its board JSON
      // truncates every Description to a little over a hundred characters, so
      // the listing can never carry it however plainly the posting states one —
      // ClassLink's three Quality Engineer roles all came back "salary not
      // stated" beside a printed 90,000.00-100,000.00.
      //
      // The employer is missing for the same shape of reason: a Paylocity token
      // is a UUID, so companyFromToken has nothing to read, and the name appears
      // only in the page title, as "<Employer> - <Job Title>".
      if (job.source === "paylocity") {
        const r = await httpFetch(job.apply_url, {
          headers: { accept: "text/html" },
          timeoutMs: 15_000,
          retries: 0,
        });
        if (!r.ok) return;
        const html = (await r.text()).slice(0, 400_000);
        // Scripts first: Paylocity ships its board JSON inline, and leaving it
        // in put a second posting's figures in this posting's text.
        const description = plainText(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " "));
        // Paylocity's list names no employer, so a name here is the catalog's and the page's own statement beats it.
        job.company = paylocityEmployer(html, job.title) || job.company;
        if (!job.salary) job.salary = extractSalary(description) || null;
        fillSnippet(job, description);
        return;
      }

      if (job.source === "greenhouse") {
        // /jobs/<id> on the platform's own host, ?gh_jid=<id> on the employer's.
        // Reading only the first lost pay on every embedded board — esri.com,
        // fglife.com, jobs.elastic.co — where the id is right there in the query.
        const id = job.apply_url.match(/jobs\/(\d+)/)?.[1] ?? job.apply_url.match(/[?&]gh_jid=(\d+)/)?.[1];
        if (!id) return;
        const r = await httpFetch(
          `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${id}`,
          { timeoutMs: 15_000, retries: 0 },
        );
        if (!r.ok) return;
        // plainText, not a local strip. The old one replaced every named
        // entity with a space, so "$79,664 &mdash; $133,120" became two
        // separate figures and only the top one was read.
        const content = plainText(text(rec(await r.json()).content));
        job.salary = extractSalary(content) || null;
        fillSnippet(job, content);
      }
    } catch {
      // Pay is a bonus; never fail a run over it.
    }
  });
}

function empty(
  rejected: NonNullable<ExpandBoardsResult["meta"]["boards_rejected"]>,
  warnings: string[],
  started: number,
): ExpandBoardsResult {
  return {
    jobs: [],
    warnings,
    meta: {
      boards: [],
      ...(rejected.length ? { boards_rejected: rejected } : {}),
      boards_expanded: 0,
      postings_seen: 0,
      fresh: 0,
      returned: 0,
      elapsed_ms: Date.now() - started,
    },
  };
}
