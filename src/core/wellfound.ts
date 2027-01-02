import { httpFetch, RateLimitedError } from "./http.js";
import { resultLimit } from "./resultLimit.js";
import { namesRecruiter } from "./expandBoards.js";
import { queryRoles, widenRoles, type RoleBreadth } from "./roleSynonyms.js";
import { sleep } from "./pacer.js";
import { log } from "../log.js";

/** Wellfound job discovery through its role browse pages. */

const BASE = "https://wellfound.com";

/** How many browse pages one call will fetch, whatever it is asked for. */
const MAX_PAGES = 12;

/** One at a time with a gap, because a burst of about ninety requests earned a 429 on every later call — including postings that had read fine a minute earlier. */
const PAGE_INTERVAL_MS = 1_200;

/** Wellfound's role slugs are kebab-case: "Senior QA Engineer" -> "qa-engineer". */
export function roleSlug(role: string, keepLead = false): string {
  return (
    role
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      // Seniority is not part of a Wellfound role slug; "senior-qa-engineer" is not a browse page, "qa-engineer" is, though ranking keeps "lead", which names the job.
      .filter(
        (word) =>
          !["senior", "sr", "junior", "jr", "staff", "principal", "ii", "iii"].includes(word) &&
          (keepLead || word !== "lead"),
      )
      .join("-")
  );
}

/** Wellfound writes locations as kebab-case too: "United States" -> "united-states". */
export function locationSlug(location: string): string {
  return location
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .join("-");
}

/** The browse pages to read for a set of roles. */
/** Every browse page these roles name, before MAX_PAGES is applied. */
export function plannedBrowseUrls(roles: string[], location?: string): string[] {
  const slugs = [...new Set(roles.map((role) => roleSlug(role)).filter(Boolean))];
  const where = location ? locationSlug(location) : "";
  const urls: string[] = [];
  for (const slug of slugs) {
    urls.push(`${BASE}/role/r/${slug}`);
    if (where) urls.push(`${BASE}/role/l/${slug}/${where}`);
  }
  return urls;
}

export function browseUrls(roles: string[], location?: string): string[] {
  const slugs = [...new Set(roles.map((role) => roleSlug(role)).filter(Boolean))];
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

/** Slug words that name a role word's field, so "test-engineer" reaches "ai-testing-engineer"; the verify step still judges the title. */
const SLUG_FIELD: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  engineer: "engineering",
  test: "testing",
});

/** Whether a posting slug plausibly matches one of the roles asked for; `literal` leaves out the field forms and keeps "lead", so "QA Lead" is not read as "qa". */
export function slugMatchesRole(slug: string, roles: string[], literal = false): boolean {
  if (!roles.length) return true;
  const words = slug.split("-");
  return roles.some((role) => {
    const wanted = roleSlug(role, literal).split("-").filter(Boolean);
    return (
      wanted.length > 0 &&
      wanted.every((word) => words.includes(word) || (!literal && words.includes(SLUG_FIELD[word] ?? word)))
    );
  });
}

/** Whether a slug holds every word of a title the caller wrote, seniority included, so "Senior QA Engineer" reaches "senior-qa-engineer" before "qa-engineer". */
function spellsWholly(slug: string, asked: string[]): boolean {
  const words = slug.split("-");
  return asked.some((role) => {
    const wanted = role
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    return wanted.length > 0 && wanted.every((word) => words.includes(word));
  });
}

/** A posting's place in the verify queue: the caller's titles with their seniority, the caller's titles, queried titles as written, queried titles by field word, widened titles, then recruiter postings unless recruiters are asked for. */
function slugTier(slug: string, asked: string[], browsed: string[], recruiting: boolean): number {
  // The title matcher's own rule, so "qa-engineer-recruiting-tools" is not taken for a recruiter.
  if (!recruiting && namesRecruiter(slug.split("-").join(" "))) return 5;
  if (spellsWholly(slug, asked)) return 0;
  if (slugMatchesRole(slug, asked, true)) return 1;
  if (slugMatchesRole(slug, browsed, true)) return 2;
  return slugMatchesRole(slug, browsed) ? 3 : 4;
}

export interface WellfoundDiscovery {
  urls: string[];
  pages: Array<{ url: string; status: number; postings: number; kept: number }>;
  /** Browse pages the roles asked for, before any cap or budget. */
  planned: number;
  /** Why fewer pages were read than planned, or null when all were read. */
  stopped: "page_cap" | "budget" | "rate_limit" | null;
  /** Matching postings found before the limit cut them to `urls`. */
  matched?: number;
}

/** Posting URLs for the given roles, ready to hand to verify_jobs. */
export async function discoverWellfound(input: {
  roles: string[];
  location?: string;
  limit?: number;
  /** False matches the roles as given; otherwise they widen at this breadth, as for every other source. */
  widen_roles?: boolean;
  role_breadth?: RoleBreadth;
  /** The titles the caller wrote, when `roles` arrives already widened; each gets its browse page. */
  asked_roles?: string[];
  /** Browse pages to read, below the hard MAX_PAGES cap. */
  max_pages?: number;
  /** Stop starting new pages once this much time has passed. */
  budget_ms?: number;
  /** Injected so the transport's own error types can be exercised in a test. */
  fetchPage?: (url: string) => Promise<Response>;
}): Promise<WellfoundDiscovery> {
  const roles = input.roles.map((r) => r.trim()).filter(Boolean);
  if (!roles.length) return { urls: [], pages: [], planned: 0, stopped: null };

  // Widened, because a browse page is one request whatever it returns and the extra role slugs cost only that.
  const widened = input.widen_roles === false ? roles : widenRoles(roles, input.role_breadth ?? "broad");
  const capped = Math.max(1, Math.min(input.max_pages ?? MAX_PAGES, MAX_PAGES));
  // browseUrls applies MAX_PAGES itself, so the honest count of what the roles asked for is taken before either cap; truncating quietly is how bounded coverage came to be reported as complete.
  // Browse pages only for the titles worth a request, so variants and leadership titles do not take the core titles' pages under the cap; postings on them are still kept by the whole list.
  const browsed = queryRoles(widened, input.asked_roles ?? roles);
  const planned = plannedBrowseUrls(browsed, input.location).length;
  const urls = browseUrls(browsed, input.location).slice(0, capped);
  let stopped: WellfoundDiscovery["stopped"] = urls.length < planned ? "page_cap" : null;
  const started = Date.now();
  // Each posting's verify tier, so exact titles reach the verify cap before postings only a field word or widened title let through; "QA Lead" slugs to "qa", which passes every QA posting.
  const found = new Map<string, number>();
  const asked = input.asked_roles ?? roles;
  const recruiting = asked.some((role) => /recruit|sourc|talent/i.test(role));
  const pages: WellfoundDiscovery["pages"] = [];

  for (const [index, page] of urls.entries()) {
    // Checked before the gap as well as before the request: the gap is most of what a budget is spent on here.
    const outOfTime = () => input.budget_ms !== undefined && Date.now() - started >= input.budget_ms;
    if (outOfTime()) {
      log.info("wellfound discovery hit its budget", { after: index, budget_ms: input.budget_ms });
      stopped = "budget";
      break;
    }
    if (index > 0) await sleep(PAGE_INTERVAL_MS);
    // Checked again after the gap: the gap is 1.2s of a budget that can be four, so a check taken only before it starts a 20-second request past the deadline.
    if (outOfTime()) {
      log.info("wellfound discovery hit its budget during the inter-page gap", {
        after: index,
        budget_ms: input.budget_ms,
      });
      stopped = "budget";
      break;
    }
    try {
      const fetchPage = input.fetchPage ?? ((url: string) => httpFetch(url, { timeoutMs: 20_000, retries: 0 }));
      const response = await fetchPage(page);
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
          found.set(posting.url, slugTier(posting.slug, asked, browsed, recruiting));
          kept++;
        }
      }
      pages.push({ url: page, status: response.status, postings: postings.length, kept });
    } catch (error) {
      log.info("wellfound browse page failed", { url: page, error: String(error) });
      // A refusal is a 429, not an unreachable host: httpFetch throws RateLimitedError rather than returning the response, and recording it as status 0 made every real rate limit look like an outage.
      const limited = error instanceof RateLimitedError;
      pages.push({ url: page, status: limited ? 429 : 0, postings: 0, kept: 0 });
      // Once the host starts refusing, further pages only deepen the block and will cost the ability to read the postings already found.
      if (limited) {
        log.info("wellfound rate-limited; stopping discovery", { after: index + 1 });
        stopped = "rate_limit";
        break;
      }
    }
  }

  if (!stopped && pages.length < urls.length) stopped = "budget";
  return {
    urls: [...found.keys()]
      .map((url, index) => ({ url, index, tier: found.get(url)! }))
      .sort((x, y) => x.tier - y.tier || x.index - y.index)
      .map(({ url }) => url)
      .slice(0, resultLimit(input.limit, 100)),
    pages,
    planned,
    stopped,
    matched: found.size,
  };
}
