import { httpFetch } from "./http.js";
import { log } from "../log.js";

/**
 * Apple's own careers API.
 *
 * Apple is one employer, not a platform, and it would normally be out of scope
 * — but it is also 6,000 open roles behind a site that nothing else here can
 * read. It publishes no schema.org markup at all, not even on an individual job
 * page, so the careers-page reader finds nothing; its listing renders entirely
 * from JavaScript. Search engines index it because it is Apple, which is
 * exactly the ranking-shaped coverage this tool exists to get behind.
 *
 * Its own API answers all of it. A token is fetched from Apple's endpoint and
 * returned with the cookies that go with it, and the search takes a page number
 * and a sort. Nothing is authenticated, nothing is scraped, and `postDateInGMT`
 * is a real timestamp to the second — which is what earns these postings the
 * same "high" confidence a Greenhouse `first_published` gets.
 */

const BASE = "https://jobs.apple.com";
/** Twenty results a page is Apple's own page size, and it is not negotiable. */
const PAGE_SIZE = 20;
/** Pages read per expansion. Newest-first, so depth buys age, not coverage. */
export const MAX_APPLE_PAGES = 10;

export interface AppleSearchResult {
  positionId?: string;
  postingTitle?: string;
  transformedPostingTitle?: string;
  postDateInGMT?: string;
  postingDate?: string;
  locations?: Array<{ city?: string; stateProvince?: string; countryName?: string }>;
  team?: { teamName?: string };
  jobSummary?: string;
  homeOffice?: boolean;
}

/** Apple leaves the parts of a location it does not have empty, rather than absent. */
export function appleLocation(locations: AppleSearchResult["locations"]): string {
  if (!Array.isArray(locations)) return "";
  return locations
    .map((place) =>
      [place?.city, place?.stateProvince, place?.countryName]
        .filter((part) => typeof part === "string" && part.trim())
        .join(", "),
    )
    .filter(Boolean)
    .join("; ");
}

/** The URL Apple's own listing links to. */
export function appleApplyUrl(job: AppleSearchResult): string {
  const slug = (job.transformedPostingTitle ?? "").trim();
  return `${BASE}/en-us/details/${job.positionId}${slug ? `/${slug}` : ""}`;
}

export interface AppleRawPosting {
  title: string;
  company: string;
  location: string;
  posted_at: string | null;
  apply_url: string;
  snippet: string;
  remote?: boolean;
  salary?: string | null;
}

/** Turns one page of Apple's search response into postings. */
export function parseAppleJobs(payload: { res?: { searchResults?: AppleSearchResult[] | null } }): AppleRawPosting[] {
  const results = payload?.res?.searchResults;
  if (!Array.isArray(results)) return [];

  const out: AppleRawPosting[] = [];
  for (const job of results) {
    if (!job?.positionId || !job?.postingTitle) continue;
    const raw = job.postDateInGMT ?? job.postingDate ?? "";
    const stamp = raw ? Date.parse(raw) : Number.NaN;
    out.push({
      title: String(job.postingTitle),
      company: "Apple",
      location: appleLocation(job.locations),
      posted_at: Number.isNaN(stamp) ? null : new Date(stamp).toISOString(),
      apply_url: appleApplyUrl(job),
      snippet: (job.jobSummary ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
      remote: job.homeOffice === true,
      // Apple states no pay in the listing, and it is never inferred.
      salary: null,
    });
  }
  return out;
}

/** Roles searched per expansion; each is its own trip through Apple's index. */
const MAX_APPLE_QUERIES = 6;

export interface AppleDeps {
  handshake?: () => Promise<{ token: string; cookie: string } | null>;
  search?: (body: unknown, ctx: { token: string; cookie: string }) => Promise<unknown>;
}

/** The token and its cookie are a pair; the search rejects either one alone. */
async function appleHandshake(): Promise<{ token: string; cookie: string } | null> {
  try {
    const response = await httpFetch(`${BASE}/api/v1/csrfToken`, { timeoutMs: 15_000, retries: 1 });
    if (!response.ok) return null;
    const token = response.headers.get("x-apple-csrf-token") ?? "";
    const cookie = (response.headers.getSetCookie?.() ?? [])
      .map((line) => line.split(";")[0])
      .filter(Boolean)
      .join("; ");
    return token ? { token, cookie } : null;
  } catch (error) {
    log.debug("apple handshake failed", { error: String(error) });
    return null;
  }
}

/**
 * Fetches Apple's openings.
 *
 * Roles are handed to Apple's own search rather than paged past. That is not an
 * optimisation, it is the difference between working and not: Apple posts
 * constantly, so the newest two hundred postings can all be from the same hour,
 * and no amount of newest-first paging reaches a particular title. With no
 * roles the search is left open and read newest-first, which is what answers a
 * freshness window.
 */
export async function fetchApple(
  pages = MAX_APPLE_PAGES,
  roles: string[] = [],
  deps: AppleDeps = {},
): Promise<AppleRawPosting[] | null> {
  const session = await (deps.handshake ?? appleHandshake)();
  if (!session) return null;

  const search =
    deps.search ??
    (async (body: unknown, ctx: { token: string; cookie: string }): Promise<unknown> => {
      const response = await httpFetch(`${BASE}/api/v1/search`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-apple-csrf-token": ctx.token,
          ...(ctx.cookie ? { cookie: ctx.cookie } : {}),
        },
        body: JSON.stringify(body),
        timeoutMs: 25_000,
        retries: 1,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    });

  const queries = roles.filter((r) => r.trim()).slice(0, MAX_APPLE_QUERIES);
  const byUrl = new Map<string, AppleRawPosting>();
  let readAnything = false;

  for (const query of queries.length ? queries : [""]) {
    for (let page = 1; page <= Math.max(1, pages); page++) {
      try {
        const payload = await search(
          { query, filters: {}, page, locale: "en-us", sort: "newest", format: { longDate: "MMMM D, YYYY" } },
          session,
        );
        const parsed = parseAppleJobs(payload as Parameters<typeof parseAppleJobs>[0]);
        readAnything = true;
        for (const posting of parsed) byUrl.set(posting.apply_url, posting);
        if (parsed.length < PAGE_SIZE) break;
      } catch (error) {
        log.debug("apple page failed", { query, page, error: String(error) });
        break;
      }
    }
  }

  // Nothing read at all is an unreadable board; an empty result is an answer.
  return readAnything ? [...byUrl.values()] : null;
}
