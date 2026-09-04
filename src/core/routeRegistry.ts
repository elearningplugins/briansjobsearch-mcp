/**
 * Every way this server can reach a job, in one list.
 *
 * Before this existed, "search all sources" could not be answered, let alone
 * tested. SOURCES enumerated web-search domains and nothing else, so the
 * Wellfound `/role/` crawl, the SmartRecruiters and Workable indexes, the
 * catalog sweep, board expansion, career-page following and the Hacker News and
 * Bluesky board discoverers were each reachable only by knowing they were
 * there. `sources: ["wellfound"]` selected the web domain and silently left the
 * specialized crawl out. DEFAULT_SOURCES quietly dropped nvoids, builtin and
 * glassdoor with no statement anywhere that "everything" excluded them.
 *
 * So a route is declared here with its kind, what it emits, which filters it
 * actually applies, the bound on the work it may do, and whether omitting
 * `sources` selects it. `list_sources` is derived from this, and the tests
 * assert the registry against the modules it describes, so the two cannot drift
 * apart quietly.
 *
 * What "everything" means, precisely: attempting every registered route whose
 * `default` is true, within each route's declared bound, and reporting any
 * route that did not complete. It does not mean exhaustive coverage of the web,
 * of any platform, or of the catalog — every route here is bounded, and a
 * bounded route that stops early is a reported partial result, not a failure.
 */
import { SOURCES, DEFAULT_SOURCES } from "./sources.js";
import { VENDOR_INDEX_PLATFORMS } from "./vendorSearch.js";
import { CATALOG_SWEEP_BUDGET_MS } from "./catalogSweep.js";
import { MAX_FOLLOWED_PAGES } from "./careerPage.js";
import { MAX_SCAN_PAGES } from "./siteScan.js";

/** What kind of machinery the route is. */
export type RouteKind =
  /** Delegated web search against a `site:`-scoped domain set. */
  | "web"
  /** A cross-company platform index answered by one vendor API. */
  | "index"
  /** The shipped board catalog, read board by board. */
  | "catalog"
  /** Reading a known board or page directly. */
  | "board"
  /** Finds boards to read later; emits no jobs of its own. */
  | "discovery";

/** What the route hands back. */
export type RouteOutput = "jobs" | "urls" | "boards";

/** Filters a route genuinely applies to its own results. */
export type RouteFilter =
  | "roles"
  | "keywords"
  | "location"
  | "seniority"
  | "remote"
  | "exclude"
  | "freshness_hours"
  | "country"
  | "industry";

export interface SearchRoute {
  /** Stable id. Also the `sources` token when `selector` is not set. */
  id: string;
  label: string;
  kind: RouteKind;
  output: RouteOutput;
  /**
   * The `sources` token that selects this route. Usually the id; Wellfound's
   * two routes share the token "wellfound" so one name controls both, and the
   * index routes share the token of the platform they read.
   */
  selector: string;
  /** True when omitting `sources` selects this route. */
  default: boolean;
  /** Why it is not selected by default. Required when `default` is false. */
  excluded_reason?: string;
  /** Filters this route applies itself. Everything else must be refined later. */
  filters: RouteFilter[];
  /** The documented bound on the work this route may do in one run. */
  bounds: string;
  /** The module and function that runs it, so the audit points at real code. */
  runner: string;
  /** True when postings from this route carry the platform's own timestamp. */
  authoritative_timestamp: boolean;
  /** True when this route's postings always lose to a first-party ATS in dedupe. */
  aggregator: boolean;
  /**
   * True when the route runs for whatever sources were chosen, rather than
   * being chosen itself.
   *
   * The catalog sweep and board expansion are not platforms a caller picks
   * between: `sources: ["greenhouse"]` means read Greenhouse — through search,
   * through the catalogued Greenhouse boards, and by expanding the boards that
   * turns up. Treating them as selectable made a Greenhouse-only search look
   * like a run with no catalog leg, which is not what it does and not what a
   * caller asked for.
   */
  cross_cutting?: boolean;
}

const WEB_FILTERS: RouteFilter[] = ["roles", "keywords", "location", "seniority", "freshness_hours"];

/**
 * Aggregators are off by default and this says so out loud.
 *
 * They are indexed heavily and they do return postings, but none of the three
 * can be attributed to an employer with confidence: nvoids never names the end
 * client, and builtin and glassdoor republish a requisition that already exists
 * on the employer's own ATS. Including them by default would inflate every
 * count with copies of results the first-party routes already found. They stay
 * one `sources` entry away rather than being removed, because a caller
 * deliberately looking for staffing reqs has a real use for them.
 */
const AGGREGATOR_REASON =
  "Aggregator: postings are reposts or cannot be attributed to a named employer, " +
  "so they would duplicate first-party ATS results. Name it in `sources` to include it.";

function webRoutes(): SearchRoute[] {
  return SOURCES.map((source) => ({
    id: source.slug,
    label: source.label,
    kind: "web" as const,
    output: "urls" as const,
    selector: source.slug,
    default: DEFAULT_SOURCES.includes(source.slug),
    ...(source.aggregator ? { excluded_reason: AGGREGATOR_REASON } : {}),
    filters: WEB_FILTERS,
    bounds:
      "One delegated web search per role per source, scoped by the source's site clause. " +
      "Depth and ranking belong to the caller's search tool; a stale hit is a pointer to a board, not a dead end.",
    runner: "core/searchPlan.buildSearchPlan (delegated) / core/findJobs.findJobs (scraped fallback)",
    authoritative_timestamp: Boolean(source.structured),
    aggregator: Boolean(source.aggregator),
  }));
}

function indexRoutes(): SearchRoute[] {
  return VENDOR_INDEX_PLATFORMS.map((platform) => ({
    id: `${platform}-index`,
    label: `${platform === "smartrecruiters" ? "SmartRecruiters" : "Workable"} cross-company index`,
    kind: "index" as const,
    output: "jobs" as const,
    // One name controls the platform. Asking for "workable" and getting the
    // web domain but not the index that answers for every Workable company at
    // once is the sort of split this registry exists to remove.
    selector: platform,
    default: true,
    filters: ["roles", "remote", "exclude", "freshness_hours"],
    bounds: "Shared vendor budget (default 8s) across at most 24 queries and 3 pages each; reports `exhausted` when titles went unsearched.",
    runner: "core/vendorSearch.vendorSearch",
    authoritative_timestamp: true,
    aggregator: false,
  }));
}

const SPECIAL_ROUTES: SearchRoute[] = [
  {
    id: "wellfound-roles",
    label: "Wellfound role-page discovery",
    kind: "discovery",
    output: "urls",
    // Shares the token with the wellfound web route on purpose: #72 asks that
    // `sources: ["wellfound"]` mean all of Wellfound, not the half of it that
    // happens to be a search domain.
    selector: "wellfound",
    default: true,
    filters: ["roles", "location"],
    bounds: "One `/role/` page per role, fetched sequentially with a 1.2s gap; stops on the first rate-limited response.",
    runner: "core/wellfound.discoverWellfound",
    authoritative_timestamp: false,
    aggregator: false,
  },
  {
    id: "catalog",
    label: "Shipped board catalog sweep",
    kind: "catalog",
    output: "jobs",
    selector: "catalog",
    default: true,
    filters: ["roles", "remote", "exclude", "freshness_hours", "country", "industry"],
    bounds: `Reads the selected catalog slice 50 boards at a time and stops at whichever comes first: enough jobs, the budget (default ${CATALOG_SWEEP_BUDGET_MS}ms for a sample, unbounded for an exhaustive sweep), or the end of the slice. Always reports which.`,
    runner: "core/catalogSweep.catalogSweep",
    cross_cutting: true,
    authoritative_timestamp: true,
    aggregator: false,
  },
  {
    id: "expand-boards",
    label: "Board expansion",
    kind: "board",
    output: "jobs",
    selector: "expand-boards",
    default: true,
    filters: ["roles", "remote", "exclude", "freshness_hours"],
    bounds: "Every board named by URL or company name in one call; each board is read in one or two requests.",
    runner: "core/expandBoards.expandBoards",
    cross_cutting: true,
    authoritative_timestamp: true,
    aggregator: false,
  },
  {
    id: "career-page",
    label: "Company career page",
    kind: "board",
    output: "jobs",
    selector: "career-page",
    // Needs a URL the caller supplies, so it cannot run as part of an
    // unqualified "search everything" — there is nothing to point it at.
    default: false,
    excluded_reason: "Needs a career-page URL from the caller; there is nothing to point it at in an unqualified search.",
    filters: ["roles", "freshness_hours"],
    bounds: `Follows at most ${MAX_FOLLOWED_PAGES} linked pages from the page given.`,
    runner: "core/careerPage.expandCareerPage",
    authoritative_timestamp: false,
    aggregator: false,
  },
  {
    id: "site-scan",
    label: "Site scan for an employer's ATS",
    kind: "discovery",
    output: "boards",
    selector: "site-scan",
    default: false,
    excluded_reason: "Needs a company domain from the caller; there is nothing to point it at in an unqualified search.",
    filters: [],
    bounds: `At most ${MAX_SCAN_PAGES} pages and 4 scripts per site.`,
    runner: "core/siteScan.scanSite",
    authoritative_timestamp: false,
    aggregator: false,
  },
  {
    id: "hacker-news",
    label: "Hacker News “Who is hiring” board discovery",
    kind: "discovery",
    output: "boards",
    selector: "hacker-news",
    // Emits boards, not jobs, and the boards it finds are the same ones the
    // catalog already holds a day later. It belongs on a refresh cadence
    // (#75), not on the critical path of a search a user is waiting on.
    default: false,
    excluded_reason: "Feeds the board catalog rather than answering a query; runs on a refresh cadence, not per search.",
    filters: [],
    bounds: "The most recent monthly thread, read once; comment pages are bounded by the thread.",
    runner: "core/hackerNews.discoverHackerNewsBoards",
    authoritative_timestamp: false,
    aggregator: false,
  },
  {
    id: "bluesky",
    label: "Bluesky job-feed board discovery",
    kind: "discovery",
    output: "boards",
    selector: "bluesky",
    default: false,
    excluded_reason: "Feeds the board catalog rather than answering a query; runs on a refresh cadence, not per search.",
    filters: [],
    bounds: "A fixed set of job feeds, paged with a cursor up to the caller's page limit.",
    runner: "core/bluesky.discoverBlueskyBoards",
    authoritative_timestamp: false,
    aggregator: false,
  },
];

/**
 * The coverage claim, in one sentence, so nothing else has to guess at it.
 *
 * Stated as a bound rather than a promise: every route here stops somewhere,
 * and a route that stopped early is a partial result the run reports, not a
 * silent gap and not a failure.
 */
export const EVERYTHING_MEANS =
  "Omitting `sources` attempts every default route within its declared bound and reports any route " +
  "that did not complete. It does not mean exhaustive coverage of the web, of a platform, or of the " +
  "catalog. Aggregators (nvoids, builtin, glassdoor) and the caller-directed and refresh routes are " +
  "excluded by default and each says why; name one in `sources` to include it.";

/** Every route this server can run. */
export const ROUTES: SearchRoute[] = [...webRoutes(), ...indexRoutes(), ...SPECIAL_ROUTES];

/** The routes an omitted `sources` selects. This is what "everything" means. */
export const DEFAULT_ROUTES: SearchRoute[] = ROUTES.filter((r) => r.default);

/** Every `sources` token the registry accepts, deduplicated. */
export const ROUTE_SELECTORS: string[] = [...new Set(ROUTES.map((r) => r.selector))];

export function routeById(id: string): SearchRoute | undefined {
  return ROUTES.find((r) => r.id === id);
}

/** Every route a `sources` token selects. One token can select several. */
export function routesForSelector(selector: string): SearchRoute[] {
  return ROUTES.filter((r) => r.selector === selector);
}

export interface RouteSelection {
  /** The routes that will run. */
  routes: SearchRoute[];
  /** Tokens in `sources` that match no route. */
  unknown: string[];
  /** True when `sources` was omitted, i.e. this is the "everything" contract. */
  everything: boolean;
}

/**
 * Resolve a `sources` list to routes.
 *
 * Omitted or empty means every default route — the one documented meaning.
 * A named token selects every route that shares it, so "wellfound" brings both
 * Wellfound routes and "workable" brings the web domain and the index together.
 * Naming an aggregator opts it in; that is the only way it runs.
 */
export function selectRoutes(sources?: string[]): RouteSelection {
  const named = (sources ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!named.length) return { routes: DEFAULT_ROUTES, unknown: [], everything: true };

  const wanted = new Set(named);
  // A cross-cutting route runs alongside whatever was named, unless the caller
  // named it explicitly to run it alone.
  const namedCrossCutting = ROUTES.some((r) => r.cross_cutting && wanted.has(r.selector));
  const routes = ROUTES.filter(
    (r) => wanted.has(r.selector) || (r.cross_cutting && r.default && !namedCrossCutting),
  );
  const unknown = named.filter((token) => !ROUTE_SELECTORS.includes(token));
  return { routes, unknown, everything: false };
}
