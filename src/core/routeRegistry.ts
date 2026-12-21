/** Every way this server can reach a job, in one list. */
import { SOURCES, DEFAULT_SOURCES, normalizeSources } from "./sources.js";
import { VENDOR_INDEX_PLATFORMS } from "./vendorSearch.js";
import { CATALOG_SWEEP_BUDGET_MS } from "./catalogSweep.js";
import { MAX_FOLLOWED_PAGES } from "./careerPage.js";
import { MAX_SCAN_PAGES } from "./siteScan.js";

/** What kind of machinery the route is. */
export { normalizeSources };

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
  "roles" | "keywords" | "location" | "seniority" | "remote" | "exclude" | "freshness_hours" | "country" | "industry";

export interface SearchRoute {
  /** Stable id. Also the `sources` token when `selector` is not set. */
  id: string;
  label: string;
  kind: RouteKind;
  output: RouteOutput;
  /** The `sources` token that selects this route. */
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
  /** True when the route only runs from its own tool, because it needs an argument `sources` cannot carry. */
  caller_directed?: boolean;
  /** True when the route runs for whatever sources were chosen, rather than being chosen itself. */
  cross_cutting?: boolean;
  /** True when the route runs as part of a search rather than being named in it. */
  internal?: boolean;
  /** True when the route runs on a refresh cadence and `sources` cannot select it. */
  cadence_only?: boolean;
}

const WEB_FILTERS: RouteFilter[] = ["roles", "keywords", "location", "seniority", "freshness_hours"];

/** Aggregators are off by default and this says so out loud. */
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
    // One name controls the platform.
    selector: platform,
    default: true,
    filters: ["roles", "remote", "exclude", "freshness_hours"],
    bounds:
      "Shared vendor budget (default 8s) across at most 24 queries and 3 pages each; reports `exhausted` when titles went unsearched.",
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
    // Shares the token with the wellfound web route so `sources: ["wellfound"]` means all of Wellfound.
    selector: "wellfound",
    default: true,
    // Discovery applies roles and location; verification applies freshness and exclude, and the leg itself applies remote.
    filters: ["roles", "location", "freshness_hours", "exclude", "remote"],
    bounds:
      "One `/role/` page per role, fetched sequentially with a 1.2s gap; stops on the first rate-limited response.",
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
    internal: true,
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
    internal: true,
    authoritative_timestamp: true,
    aggregator: false,
  },
  {
    id: "career-page",
    label: "Company career page",
    kind: "board",
    output: "jobs",
    selector: "career-page",
    // Needs a URL the caller supplies, so it cannot run as part of an unqualified "search everything" — there is nothing to point it at.
    default: false,
    excluded_reason:
      "Needs a career-page URL from the caller; there is nothing to point it at in an unqualified search.",
    filters: ["roles", "freshness_hours"],
    bounds: `Follows at most ${MAX_FOLLOWED_PAGES} linked pages from the page given.`,
    runner: "core/careerPage.expandCareerPage",
    caller_directed: true,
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
    excluded_reason:
      "Needs a company domain from the caller; there is nothing to point it at in an unqualified search.",
    filters: [],
    bounds: `At most ${MAX_SCAN_PAGES} pages and 4 scripts per site.`,
    runner: "core/siteScan.scanSite",
    caller_directed: true,
    authoritative_timestamp: false,
    aggregator: false,
  },
  {
    id: "hacker-news",
    label: "Hacker News “Who is hiring” board discovery",
    kind: "discovery",
    output: "boards",
    selector: "hacker-news",
    // Emits boards, not jobs, and the boards it finds are the same ones the catalog already holds a day later.
    default: false,
    excluded_reason:
      "Feeds the board catalog rather than answering a query; runs on a refresh cadence, not per search.",
    cadence_only: true,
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
    excluded_reason:
      "Feeds the board catalog rather than answering a query; runs on a refresh cadence, not per search.",
    cadence_only: true,
    filters: [],
    bounds: "A fixed set of job feeds, paged with a cursor up to the caller's page limit.",
    runner: "core/bluesky.discoverBlueskyBoards",
    authoritative_timestamp: false,
    aggregator: false,
  },
];

/** The coverage claim, in one sentence, so nothing else has to guess at it. */
export const EVERYTHING_MEANS =
  "Omitting `sources` attempts every default route within its declared bound and reports any route " +
  "that did not complete. It does not mean exhaustive coverage of the web, of a platform, or of the " +
  "catalog. Aggregators (nvoids, builtin, glassdoor) are excluded by default and each says why; name one in " +
  "`sources` to include it. The caller-directed routes are not selectable at all: `career-page` needs a URL and " +
  "`site-scan` needs a domain, which a `sources` array cannot carry, so reach them through expand_career_page and " +
  "scan_site instead. The refresh routes are not selectable either: they keep the " +
  "board catalog current on their own cadence, and a search can neither start nor suppress them. The catalog sweep and " +
  "board expansion are stages every selected platform goes through rather than platforms in their own right, so they " +
  "are not `sources` tokens either.";

/** Every route this server can run. */
export const ROUTES: SearchRoute[] = [...webRoutes(), ...indexRoutes(), ...SPECIAL_ROUTES];

/** The routes an omitted `sources` selects. This is what "everything" means. */
export const DEFAULT_ROUTES: SearchRoute[] = ROUTES.filter((r) => r.default);

/** Every `sources` token the registry accepts, deduplicated. */
export const ROUTE_SELECTORS: string[] = [
  ...new Set(ROUTES.filter((r) => !r.cadence_only && !r.internal && !r.caller_directed).map((r) => r.selector)),
];

/** Tokens naming a route only its own tool can start, which `sources` cannot select. */
export const CALLER_DIRECTED_SELECTORS: string[] = [
  ...new Set(ROUTES.filter((r) => r.caller_directed).map((r) => r.selector)),
];

/** Tokens naming a stage of every search, which `sources` does not select. */
export const INTERNAL_SELECTORS: string[] = [...new Set(ROUTES.filter((r) => r.internal).map((r) => r.selector))];

/** Tokens naming a refresh route, which `sources` cannot start or suppress. */
export const CADENCE_ONLY_SELECTORS: string[] = [
  ...new Set(ROUTES.filter((r) => r.cadence_only).map((r) => r.selector)),
];

/** Tokens in a `sources` list that name nothing the registry knows, compared trimmed and lowercased as the search compares them. */
export function unknownSourceTokens(tokens: string[]): string[] {
  const known = new Set([
    ...ROUTE_SELECTORS,
    ...CALLER_DIRECTED_SELECTORS,
    ...INTERNAL_SELECTORS,
    ...CADENCE_ONLY_SELECTORS,
  ]);
  return tokens.filter((token) => token.trim() && !known.has(token.trim().toLowerCase()));
}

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
  /** Tokens naming a refresh route, which a search can neither start nor suppress. */
  cadence_only: string[];
  /** Tokens naming a route only its own tool can start, with the tool to call instead. */
  caller_directed: string[];
  /** Tokens naming a stage of every search, which `sources` does not select. */
  internal: string[];
  /** True when `sources` was omitted, i.e. this is the "everything" contract. */
  everything: boolean;
}

/** Resolve a `sources` list to routes. */
export function selectRoutes(sources?: string[]): RouteSelection {
  const named = normalizeSources(sources) ?? [];
  if (!named.length) {
    return {
      routes: DEFAULT_ROUTES,
      unknown: [],
      cadence_only: [],
      caller_directed: [],
      internal: [],
      everything: true,
    };
  }

  // A refresh route is never selected by a search: it keeps the board catalog current on its own clock, and naming it here used to look like it enabled something.
  const cadenceOnly = named.filter((token) => CADENCE_ONLY_SELECTORS.includes(token));
  const internal = named.filter((token) => INTERNAL_SELECTORS.includes(token));
  // A caller-directed route needs a URL or a domain that a `sources` array cannot carry, so naming it here used to look like it selected something.
  const callerDirected = named.filter((token) => CALLER_DIRECTED_SELECTORS.includes(token));
  const wanted = new Set(named);
  // An internal stage runs for whatever platforms were named; it is never selected on its own.
  const routes = ROUTES.filter(
    (r) => !r.cadence_only && !r.caller_directed && (r.internal ? r.default : wanted.has(r.selector)),
  );
  const unknown = named.filter(
    (token) =>
      !ROUTE_SELECTORS.includes(token) &&
      !CADENCE_ONLY_SELECTORS.includes(token) &&
      !CALLER_DIRECTED_SELECTORS.includes(token) &&
      !INTERNAL_SELECTORS.includes(token),
  );
  return { routes, unknown, cadence_only: cadenceOnly, caller_directed: callerDirected, internal, everything: false };
}

/** What a caller should hear about a `sources` list: tokens that name nothing, and tokens that name something `sources` cannot select, with what to call instead. */
export function sourceSelectionWarnings(
  requested: string[] | undefined,
  resolved: Array<{ slug: string }>,
  selection: RouteSelection,
): string[] {
  const warnings: string[] = [];
  if (requested?.length && resolved.length !== requested.length) {
    const known = new Set(resolved.map((s) => s.slug));
    // A token the registry recognises is never "unknown", even when it names a stage or a cadence rather than a platform; those are explained below.
    const recognised = new Set([...selection.cadence_only, ...selection.caller_directed, ...selection.internal]);
    const unknown = requested.filter((s) => !known.has(s) && !recognised.has(s.trim().toLowerCase()));
    if (unknown.length)
      warnings.push(`Ignored unknown sources: ${unknown.join(", ")}. Call list_sources for valid slugs.`);
  }
  // Naming a refresh route looked like it enabled something; it never could, so say so rather than silently ignoring it.
  if (selection.cadence_only.length) {
    warnings.push(
      `${selection.cadence_only.join(" and ")} keep the board catalog current on their own cadence and cannot be selected per search; ` +
        "a search neither starts nor suppresses them. See board_refresh in list_sources.",
    );
  }
  // Naming one of these looked selectable and then failed as "unknown", because the URL or domain it needs cannot travel in a `sources` array.
  if (selection.caller_directed.length) {
    const tools = selection.caller_directed.map((t) => (t === "career-page" ? "expand_career_page" : "scan_site"));
    warnings.push(
      `${selection.caller_directed.join(" and ")} cannot be selected through \`sources\`: each needs a URL or domain to point at. ` +
        `Call ${tools.join(" and ")} instead.`,
    );
  }
  if (selection.internal.length) {
    warnings.push(
      `${selection.internal.join(" and ")} run as stages of a search rather than as platforms you name; ` +
        "`sources` selects platforms, and every selected platform goes through them.",
    );
  }
  return warnings;
}
