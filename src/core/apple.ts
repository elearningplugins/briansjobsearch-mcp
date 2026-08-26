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
      [place?.city, place?.stateProvince, place?.countryName].filter((part) => typeof part === "string" && part.trim()).join(", "),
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

/**
 * Fetches Apple's openings, newest first.
 *
 * The token and its cookies are a pair: the token comes back as a header on the
 * same request that sets the session cookie, and the search rejects either one
 * without the other.
 */
export async function fetchApple(pages = MAX_APPLE_PAGES): Promise<AppleRawPosting[] | null> {
  let token: string;
  let cookie: string;
  try {
    const handshake = await httpFetch(`${BASE}/api/v1/csrfToken`, { timeoutMs: 15_000, retries: 1 });
    if (!handshake.ok) return null;
    token = handshake.headers.get("x-apple-csrf-token") ?? "";
    cookie = (handshake.headers.getSetCookie?.() ?? [])
      .map((line) => line.split(";")[0])
      .filter(Boolean)
      .join("; ");
    if (!token) return null;
  } catch (error) {
    log.debug("apple handshake failed", { error: String(error) });
    return null;
  }

  const postings: AppleRawPosting[] = [];
  for (let page = 1; page <= Math.max(1, pages); page++) {
    try {
      const response = await httpFetch(`${BASE}/api/v1/search`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-apple-csrf-token": token,
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify({
          filters: {},
          page,
          locale: "en-us",
          // Newest first, so a freshness window is answered by the first pages
          // rather than by reading six thousand postings.
          sort: "newest",
          format: { longDate: "MMMM D, YYYY" },
        }),
        timeoutMs: 25_000,
        retries: 1,
      });
      // A first page that will not answer is a broken board, not an empty one.
      if (!response.ok) return page === 1 ? null : postings;
      const parsed = parseAppleJobs((await response.json()) as never);
      postings.push(...parsed);
      if (parsed.length < PAGE_SIZE) break;
    } catch (error) {
      log.debug("apple page failed", { page, error: String(error) });
      if (page === 1) return null;
      break;
    }
  }
  return postings;
}
