import { httpFetch, RateLimitedError } from "./http.js";
import { widenRoles } from "./roleSynonyms.js";
import { sleep } from "./pacer.js";
import { log } from "../log.js";

/**
 * Wellfound job discovery through its role browse pages.
 *
 * Wellfound is the awkward case among the sources: it has no per-company board
 * API, and the pages that would let you walk from a company to its postings —
 * `/company/<name>` and `/company/<name>/jobs` — answer 403 to anything that is
 * not a browser. So the trick that makes Greenhouse, Lever and Ashby work, where
 * one stale search hit expands into a whole board, has nothing to grip.
 *
 * Its `/role/...` browse pages do serve, though, and they list postings with
 * links. `robots.txt` disallows `/search`, `/u/`, `/re/`, `/_jobs/` and the
 * query-parameter job forms; `/role/` and `/jobs/` are not among them, and the
 * file declares a sitemap that turns out to hold only marketing pages. So the
 * browse pages are the one sanctioned way in.
 *
 * Individual postings then read perfectly through the normal enrichment path —
 * schema.org JobPosting with `datePosted` and `baseSalary` — so discovery was
 * the only missing piece.
 */

const BASE = "https://wellfound.com";

/** How many browse pages one call will fetch, whatever it is asked for. */
const MAX_PAGES = 12;

/**
 * Pause between browse pages.
 *
 * Wellfound rate-limits in earnest: a burst of about ninety requests earned a
 * 429 on every subsequent call, including postings that had read perfectly a
 * minute earlier. Discovery is worthless if it costs the ability to then read
 * what it found, so these go one at a time with a gap.
 */
const PAGE_INTERVAL_MS = 1_200;

/** Wellfound's role slugs are kebab-case: "Senior QA Engineer" -> "qa-engineer". */
export function roleSlug(role: string): string {
  return role
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    // Seniority is not part of a Wellfound role slug; "senior-qa-engineer" is
    // not a browse page, "qa-engineer" is.
    .filter((word) => !["senior", "sr", "junior", "jr", "staff", "principal", "lead", "ii", "iii"].includes(word))
    .join("-");
}

/** Wellfound writes locations as kebab-case too: "United States" -> "united-states". */
export function locationSlug(location: string): string {
  return location.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).join("-");
}

/**
 * The browse pages to read for a set of roles.
 *
 * `/role/r/<role>` is the remote list and `/role/l/<role>/<location>` the
 * located one; asking for both costs one extra request and covers postings that
 * name a city while still being remote.
 */
export function browseUrls(roles: string[], location?: string): string[] {
  const slugs = [...new Set(roles.map(roleSlug).filter(Boolean))];
  const where = location ? locationSlug(location) : "";
  const urls: string[] = [];
  for (const slug of slugs) {
    urls.push(`${BASE}/role/r/${slug}`);
    if (where) urls.push(`${BASE}/role/l/${slug}/${where}`);
  }
  return urls.slice(0, MAX_PAGES);
}

/** Every posting link on a browse page, as absolute URLs plus their slug. */
export function postingsInPage(html: string): Array<{ url: string; slug: string }> {
  const seen = new Map<string, string>();
  for (const match of html.matchAll(/\/jobs\/(\d+)-([a-z0-9-]+)/g)) {
    const [, id, slug] = match;
    if (!seen.has(id)) seen.set(id, slug);
  }
  return [...seen].map(([id, slug]) => ({ url: `${BASE}/jobs/${id}-${slug}`, slug }));
}

/**
 * Whether a posting slug plausibly matches one of the roles asked for.
 *
 * This is not belt-and-braces. An unrecognised role slug does not 404 — it
 * quietly serves a generic list, so `/role/r/nonsense-role-xyz` comes back 200
 * with 51 jobs. Without this check a typo would return a page of unrelated
 * postings that look like results.
 */
export function slugMatchesRole(slug: string, roles: string[]): boolean {
  if (!roles.length) return true;
  const words = slug.split("-");
  return roles.some((role) => {
    const wanted = roleSlug(role).split("-").filter(Boolean);
    return wanted.length > 0 && wanted.every((word) => words.includes(word));
  });
}

export interface WellfoundDiscovery {
  urls: string[];
  pages: Array<{ url: string; status: number; postings: number; kept: number }>;
}

/**
 * Posting URLs for the given roles, ready to hand to verify_jobs.
 *
 * Returns URLs rather than jobs: Wellfound publishes no authoritative timestamp
 * on the browse page, so every posting still has to be read individually, which
 * is exactly what verify_jobs does.
 */
export async function discoverWellfound(input: {
  roles: string[];
  location?: string;
  limit?: number;
  /**
   * Browse pages to read, below the hard MAX_PAGES cap.
   *
   * Twelve pages at a 1.2-second gap is about fifteen seconds, which is fine
   * for a sweep someone watches and far too long inside a request a host is
   * holding open. A direct search asks for two or three.
   */
  max_pages?: number;
  /** Stop starting new pages once this much time has passed. */
  budget_ms?: number;
}): Promise<WellfoundDiscovery> {
  const roles = input.roles.map((r) => r.trim()).filter(Boolean);
  if (!roles.length) return { urls: [], pages: [] };

  // Widened, because a browse page is one request whatever it returns and the
  // extra role slugs cost only that.
  const widened = widenRoles(roles);
  const capped = Math.max(1, Math.min(input.max_pages ?? MAX_PAGES, MAX_PAGES));
  const urls = browseUrls(widened, input.location).slice(0, capped);
  const started = Date.now();
  const found = new Map<string, string>();
  const pages: WellfoundDiscovery["pages"] = [];

  for (const [index, page] of urls.entries()) {
    // Checked before the gap as well as before the request: the gap is most of
    // what a budget is spent on here.
    if (input.budget_ms !== undefined && Date.now() - started >= input.budget_ms) {
      log.info("wellfound discovery hit its budget", { after: index, budget_ms: input.budget_ms });
      break;
    }
    if (index > 0) await sleep(PAGE_INTERVAL_MS);
    try {
      const response = await httpFetch(page, { timeoutMs: 20_000, retries: 0 });
      if (!response.ok) {
        pages.push({ url: page, status: response.status, postings: 0, kept: 0 });
        continue;
      }
      const html = await response.text();
      const postings = postingsInPage(html);
      let kept = 0;
      for (const posting of postings) {
        if (!slugMatchesRole(posting.slug, widened)) continue;
        if (!found.has(posting.url)) {
          found.set(posting.url, posting.slug);
          kept++;
        }
      }
      pages.push({ url: page, status: response.status, postings: postings.length, kept });
    } catch (error) {
      log.info("wellfound browse page failed", { url: page, error: String(error) });
      pages.push({ url: page, status: 0, postings: 0, kept: 0 });
      // Once the host starts refusing, further pages only deepen the block and
      // will cost the ability to read the postings already found.
      if (error instanceof RateLimitedError) {
        log.info("wellfound rate-limited; stopping discovery", { after: index + 1 });
        break;
      }
    }
  }

  return { urls: [...found.keys()].slice(0, input.limit ?? 100), pages };
}
