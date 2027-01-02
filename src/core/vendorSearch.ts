import { httpText, isAbortError } from "./http.js";
import { decodeEntities } from "./entities.js";
import { cleanTitle, jobId } from "./normalize.js";
import { rec, records, text } from "./json.js";
import { classifyWorkplace, locationJudge, searchPlaces } from "./location.js";
import { extractSalary } from "../enrich/salary.js";
import { queryRoles, widenRoles, type RoleBreadth } from "./roleSynonyms.js";
import { normalizeSources } from "./sources.js";
import { dedupe, dedupeExact } from "./dedupe.js";
import { titleMatches, titleTier, smartRecruitersWorkplace, attachSalaries } from "./expandBoards.js";
import { currentDeadline, effectiveSignal, withDeadline } from "./deadline.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { log } from "../log.js";
import { placeInWindow } from "./freshness.js";
import { resultLimit } from "./resultLimit.js";
import type { BoardRef } from "./expandBoards.js";
import type { Job } from "./types.js";

/** The ATS platforms that do run a search across every company on them. */

/** Pages per platform per role. Each is 100 results, which is plenty deep. */
export const MAX_VENDOR_PAGES = 3;
/** Total requests a search may make, across every role and both platforms. */
export const MAX_VENDOR_QUERIES = 24;

/** Bounds on the place-first requests, so they cannot use up the cap above. */
const MAX_LOCAL_PLACES = 2;
const MAX_LOCAL_ROLES = 2;

const PLATFORM_LABEL: Record<VendorIndexPlatform, string> = {
  smartrecruiters: "SmartRecruiters",
  workable: "Workable",
};
/** Eight seconds, for callers that run inside a host's request deadline. */
export const VENDOR_BUDGET_MS = 8_000;

const SMARTRECRUITERS = "https://jobs.smartrecruiters.com/sr-jobs/search";
/** Page size this asks SmartRecruiters for; a short page is the end of the results. */
const SMARTRECRUITERS_PAGE = 100;
const WORKABLE = "https://jobs.workable.com/api/v1/jobs";

/** Cross-company index platforms vendorSearch can query. */
/** Workable's "date posted" filter, as the smallest of the ranges its search offers that covers the window, or nothing past a month; relevance order otherwise buried today's postings many pages deep. */
function workableDayRange(hours: number): string {
  const range = [1, 7, 30].find((days) => days * 24 >= hours);
  return range ? `&day_range=${range}` : "";
}

export const VENDOR_INDEX_PLATFORMS = ["smartrecruiters", "workable"] as const;
export type VendorIndexPlatform = (typeof VENDOR_INDEX_PLATFORMS)[number];

/** Which vendor indexes to query given a source filter. Empty sources = both. */
export function vendorPlatformsForSources(sources?: string[]): VendorIndexPlatform[] {
  const named = normalizeSources(sources);
  if (!named?.length) return [...VENDOR_INDEX_PLATFORMS];
  const allowed = new Set(named);
  return VENDOR_INDEX_PLATFORMS.filter((p) => allowed.has(p));
}

interface ParsedPage {
  jobs: Job[];
  boards: BoardRef[];
  /** Where the next page starts, when the platform offers one. */
  next?: string | number | null;
}

/** Joins the parts of a SmartRecruiters location, skipping the ones it omits. */
function srLocation(location: Record<string, unknown> | undefined): string {
  return [location?.city, location?.region, location?.country].filter((p) => typeof p === "string" && p).join(", ");
}

/** ".../<token>/<id>-<title-slug>" and ".../<token>/<id>" name one posting. */
export function canonicalSmartRecruitersUrl(url: string): string {
  return url.replace(/^(https:\/\/jobs\.smartrecruiters\.com\/[^/]+\/\d+)-[^/?#]*/, "$1");
}

export function parseSmartRecruiters(payload: Record<string, unknown>): ParsedPage {
  const content = records(payload.content);
  const jobs: Job[] = [];
  const boards: BoardRef[] = [];
  const seenBoards = new Set<string>();

  for (const raw of content) {
    const applyUrl = canonicalSmartRecruitersUrl(text(raw.applyUrl));
    if (!applyUrl || !raw.name) continue;

    const company = rec(raw.company);
    const token = text(company.identifier);
    if (token && !seenBoards.has(token)) {
      seenBoards.add(token);
      boards.push({ source: "smartrecruiters", token });
    }

    const posted = typeof raw.releasedDate === "string" ? raw.releasedDate : null;
    const location = rec(raw.location);
    jobs.push({
      id: jobId(applyUrl),
      title: cleanTitle(decodeEntities(text(raw.name))),
      company: text(company.name) || token,
      location: srLocation(location),
      // `hybrid` is not remote, whatever a hopeful reader would like it to mean.
      remote: smartRecruitersWorkplace(location) === "remote",
      workplace: smartRecruitersWorkplace(location),
      posted_at: posted,
      // Straight from the platform, not a crawler's guess about when it looked.
      freshness_confidence: posted ? "high" : "low",
      source: "smartrecruiters",
      apply_url: applyUrl,
      snippet: "",
      salary: null,
    });
  }
  return { jobs, boards };
}

/** Strips markup and squeezes whitespace, so a snippet reads as a sentence. */
/** The whole description as words, for the salary reader. */
function fullText(html: unknown): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function snippetFrom(html: unknown): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

/** Pay from Workable's own fields when the currency is stated with it, else from any section of the posting. */
export function workablePay(raw: Record<string, unknown>, sections: unknown[]): string | null {
  // The site-wide record and the employer board's record spell the same fields differently.
  const currency = text(raw.salaryCurrencyIsoCode) || text(raw.salary_currency_iso_code);
  const period = text(raw.salaryFrequency) || text(raw.salary_frequency);
  const amounts = [raw.salaryFrom ?? raw.salary_from, raw.salaryTo ?? raw.salary_to].filter(
    (n): n is number => typeof n === "number" && n > 0,
  );
  if (currency && amounts.length) {
    const range = [...new Set(amounts)].map((n) => n.toLocaleString("en-US")).join(" – ");
    return `${currency} ${range}${period ? ` per ${period}` : ""}`;
  }
  return extractSalary(sections.map(fullText).filter(Boolean).join(" ")) || null;
}

export function parseWorkable(payload: Record<string, unknown>): ParsedPage {
  const jobs: Job[] = [];

  for (const raw of records(payload.jobs)) {
    const url = text(raw.url);
    // Drafts are visible in the index and are not open jobs.
    if (!url || !raw.title || (raw.state && raw.state !== "published")) continue;

    const posted = typeof raw.created === "string" ? raw.created : null;
    // Workable's fields are `subregion` and `countryName`.
    const where = rec(raw.location);
    const location = [where.city, where.subregion, where.countryName]
      .filter((p) => typeof p === "string" && p)
      .join(", ");

    jobs.push({
      id: jobId(url),
      title: cleanTitle(decodeEntities(text(raw.title))),
      company: text(rec(raw.company).title),
      location,
      remote: raw.workplace === "remote",
      // Workable publishes this three ways — "remote", "hybrid", "on_site" — and only the first survived the boolean.
      workplace: classifyWorkplace(text(raw.workplace), location),
      posted_at: posted,
      freshness_confidence: posted ? "high" : "low",
      source: "workable",
      apply_url: url,
      snippet: snippetFrom(raw?.description),
      // `snippetFrom` keeps the first 400 characters — the "About us" opening — and pay is stated at the bottom of a description.
      salary: workablePay(raw, [raw.description, raw.requirementsSection, raw.benefitsSection]),
    });
  }

  // Only a company UUID is published, never the account slug a Workable board is addressed by, so this platform yields jobs and no boards.
  return { jobs, boards: [], next: typeof payload?.nextPageToken === "string" ? payload.nextPageToken : null };
}

export interface VendorSearchInput {
  roles: string[];
  /** The request cap, raised by a full sweep, which has no clock and would otherwise leave most widened titles unsearched. */
  max_queries?: number;
  freshness_hours?: number;
  exclude?: string[];
  /**
   * When true, keep remote postings; when false, keep non-remote postings,
   * including hybrid and unknown postings with a false fallback. Omit for both.
   * Matches expand_boards and the catalog sweep leg.
   */
  remote?: boolean;
  // Maximum jobs to return; zero means no result-count limit, and omission defaults to 50.
  limit?: number;
  /** Where the caller wants to work; each index is asked for matches there before the wider search. */
  location?: string;
  /** When set, only query vendor indexes for these sources (smartrecruiters, workable). */
  sources?: string[];
  /** Match adjacent titles too. Default true, as everywhere else here. */
  widen_roles?: boolean;
  /** The titles the caller wrote, when `roles` arrives already widened; each is queried even where the table would only match it. */
  asked_roles?: string[];
  /** How far widening reaches. Default broad. */
  role_breadth?: RoleBreadth;
  /** Give up after this many milliseconds and return what has been found. */
  budget_ms?: number;
  /** False for internal callers that check each posting themselves, so same-labelled requisitions are not grouped before those checks. */
  group_requisitions?: boolean;
}

export interface VendorSearchDeps {
  fetch?: (url: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  now?: () => number;
  record?: (boards: Array<{ source: string; token: string; name: string }>) => void;
}

/** One platform's own outcome, so a leg is never described by the other's numbers. */
export interface VendorPlatformMeta {
  queries: number;
  jobs: number;
  /** False when a budget, the request cap, or a failure left titles unsearched. */
  exhausted: boolean;
  /** True when this platform refused or errored; the other may still have answered. */
  failed: boolean;
  /** True when some of this platform's matches were cut by the result limit, which reading out the index does not undo. */
  truncated?: boolean;
  warnings: string[];
}

export interface VendorSearchResult {
  jobs: Job[];
  boards: BoardRef[];
  warnings: string[];
  meta: {
    queries: number;
    platforms: string[];
    elapsed_ms: number;
    /** False when a budget or the request cap left titles unsearched. */
    exhausted: boolean;
    /** Distinct eligible postings found, before the result limit. */
    matched: number;
    /** Postings returned after the result limit. */
    returned: number;
    /** True when the limit cut matches: the platforms were read out, but not everything they matched is here. */
    truncated: boolean;
    /** Per platform, because one can fail while the other answers. */
    per_platform: Partial<Record<VendorIndexPlatform, VendorPlatformMeta>>;
  };
}

/** Searches every platform that publishes a cross-company index. */
export async function vendorSearch(input: VendorSearchInput, deps: VendorSearchDeps = {}): Promise<VendorSearchResult> {
  const started = Date.now();
  const now = deps.now ?? Date.now;
  const record = deps.record ?? ((boards) => recordLearnedBoards(boards));
  const fetchJson: (url: string, signal?: AbortSignal) => Promise<Record<string, unknown>> =
    deps.fetch ??
    (async (url: string, signal?: AbortSignal) => {
      const res = await httpText(url, { timeoutMs: 20_000, retries: 1, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return JSON.parse(res.text) as Record<string, unknown>;
    });

  const asked = (input.roles ?? []).map((r) => r.trim()).filter(Boolean);
  const roles = input.widen_roles === false ? asked : widenRoles(asked, input.role_breadth ?? "broad");
  const freshnessHours = input.freshness_hours ?? 24;
  const dayRange = workableDayRange(freshnessHours);
  const limit = resultLimit(input.limit, 50);
  const platforms = vendorPlatformsForSources(input.sources);
  const searchSmartRecruiters = platforms.includes("smartrecruiters");
  const searchWorkable = platforms.includes("workable");
  const maxQueries = input.max_queries ?? MAX_VENDOR_QUERIES;

  const jobs: Job[] = [];
  const boards: BoardRef[] = [];
  const warnings: string[] = [];
  let queries = 0;
  // Only the stops that bound the whole run: the request cap, the clock, and having enough jobs to stop early.
  let globalExhausted = true;
  let capStopped = false;

  // Tracked per platform, because the aggregate hid the case that matters: SmartRecruiters failing while Workable answers.
  const perPlatform: Partial<Record<VendorIndexPlatform, VendorPlatformMeta>> = {};
  for (const platform of platforms) {
    perPlatform[platform] = { queries: 0, jobs: 0, exhausted: true, failed: false, warnings: [] };
  }
  const note = (platform: VendorIndexPlatform, warning: string) => {
    warnings.push(warning);
    perPlatform[platform]?.warnings.push(warning);
  };
  // The cap can fall mid-role, where a page loop that simply ends leaves the platform looking as though it read everything there was.
  const atCap = (platform: VendorIndexPlatform, role: string): boolean => {
    if (queries < maxQueries) return false;
    capStopped = true;
    const meta = perPlatform[platform];
    if (meta?.exhausted) {
      meta.exhausted = false;
      note(
        platform,
        `Stopped at the ${maxQueries}-request cap during "${role}" on ${PLATFORM_LABEL[platform]}; more results may remain.`,
      );
    }
    return true;
  };

  // The budget is two bounds, not one.
  const clockStart = now();
  let slowestQuery = 0;
  let budgetStopped = false;

  // And this is the hard half: it ends a request already in flight, which is the only thing that bounds an endpoint that has stopped answering altogether. unref'd and cleared, so a search that finishes early never holds the process open waiting for its own deadline.
  const deadline = input.budget_ms === undefined ? undefined : new AbortController();
  const deadlineTimer = deadline ? setTimeout(() => deadline.abort(), input.budget_ms) : undefined;
  deadlineTimer?.unref?.();

  // The caller's own cancellation, which ends the search outright rather than counting as the budget running out.
  const cancelled = currentDeadline();
  const outOfTime = () => {
    if (cancelled?.aborted) throw cancelled.reason;
    if (input.budget_ms === undefined) return false;
    // Recorded rather than merely returned, so that a budget which stops the last role's pages is reported as loudly as one that stops the first's.
    if (deadline?.signal.aborted || now() + slowestQuery > clockStart + input.budget_ms) {
      budgetStopped = true;
    }
    return budgetStopped;
  };
  const timed = async (url: string) => {
    const at = now();
    try {
      return await fetchJson(url, effectiveSignal(deadline?.signal));
    } finally {
      slowestQuery = Math.max(slowestQuery, now() - at);
    }
  };

  const keep = (parsed: ParsedPage, platform: VendorIndexPlatform) => {
    const before = jobs.length;
    // Boards first, and regardless of whether any posting matched: these indexes search descriptions and company names too, so a hit may be the wrong job at a company worth knowing about for ever after.
    boards.push(...parsed.boards);

    for (const job of parsed.jobs) {
      // The caller asked about titles.
      if (roles.length && !titleMatches(job.title, roles)) continue;
      // An undated posting is still an opening and comes back flagged; a dated one outside the window, or more than an hour ahead, is ruled out by the rule every tool shares.
      const place = placeInWindow(job.posted_at, freshnessHours, now());
      if (place === "outside" || place === "future") continue;
      if (input.remote === false && job.remote) continue;
      if (input.remote === true && !job.remote) continue;
      const haystack = `${job.title} ${job.company}`.toLowerCase();
      if ((input.exclude ?? []).some((term) => term.trim() && haystack.includes(term.toLowerCase()))) continue;
      jobs.push(job);
    }
    const meta = perPlatform[platform];
    if (meta) meta.jobs += jobs.length - before;
  };

  // The caller's own titles in the caller's own place first, because a worldwide index can fill every page with jobs elsewhere.
  for (const { text: place, country } of searchPlaces(input.location).slice(0, MAX_LOCAL_PLACES)) {
    for (const role of asked.slice(0, MAX_LOCAL_ROLES)) {
      const [term, at] = [encodeURIComponent(role), encodeURIComponent(place)];
      // SmartRecruiters has no place filter and matches the word in its location, which works for a city and not for a country.
      const local: Array<[VendorIndexPlatform, string, (payload: Record<string, unknown>) => ParsedPage]> = [
        ["smartrecruiters", `${SMARTRECRUITERS}?keyword=${term}%20${at}&limit=100&offset=0`, parseSmartRecruiters],
        ["workable", `${WORKABLE}?query=${term}${dayRange}&location=${at}`, parseWorkable],
      ];
      for (const [platform, url, parse] of local) {
        if (!platforms.includes(platform) || (country && platform === "smartrecruiters") || outOfTime()) continue;
        try {
          queries++;
          perPlatform[platform]!.queries++;
          keep(parse(await timed(url)), platform);
        } catch (error) {
          if (cancelled?.aborted) throw cancelled.reason;
          // The wider search asks the same host next and reports its failure, so this extra request does not report it twice.
          if (isAbortError(error)) budgetStopped = true;
        }
      }
    }
  }

  // Breadth first: every title's first page on both platforms before any title's second, so the budget or the request cap cuts the deepest pages and not whole titles.
  // Queried titles are the widened list less its match-only titles, so variants and leadership titles never crowd the core titles out of the request cap; every posting found is still matched against the whole list.
  const searchTerms = queryRoles(roles, input.asked_roles ?? asked);
  const cursors = searchTerms.map((role) => ({
    role,
    term: encodeURIComponent(role),
    smartrecruiters: searchSmartRecruiters,
    workable: searchWorkable,
    token: null as string | null,
    searched: false,
  }));
  type Cursor = (typeof cursors)[number];

  const smartRecruitersPage = async (cursor: Cursor, page: number): Promise<void> => {
    if (atCap("smartrecruiters", cursor.role)) {
      cursor.smartrecruiters = false;
      return;
    }
    try {
      queries++;
      perPlatform.smartrecruiters!.queries++;
      const payload = await timed(`${SMARTRECRUITERS}?keyword=${cursor.term}&limit=100&offset=${page * 100}`);
      const returned = Array.isArray(payload?.content) ? payload.content.length : 0;
      const parsed = parseSmartRecruiters(payload);
      // SmartRecruiters answers newest-first, so a page of results older than the window means every page behind it is older still.
      if (!parsed.jobs.length) {
        cursor.smartrecruiters = false;
        return;
      }
      keep(parsed, "smartrecruiters");
      if (page < MAX_VENDOR_PAGES - 1) return;
      cursor.smartrecruiters = false;
      // Only a page the platform actually filled means another exists; a short final page is the end of the results, cap or no cap.
      if (returned >= SMARTRECRUITERS_PAGE) {
        perPlatform.smartrecruiters!.exhausted = false;
        note(
          "smartrecruiters",
          `Stopped at the ${MAX_VENDOR_PAGES}-page cap for "${cursor.role}" on SmartRecruiters; more results may remain.`,
        );
      }
    } catch (error) {
      cursor.smartrecruiters = false;
      if (cancelled?.aborted) throw cancelled.reason;
      // An abort here is the budget expiring mid-request, which the budget's own warning already reports.
      if (isAbortError(error)) {
        budgetStopped = true;
        return;
      }
      perPlatform.smartrecruiters!.failed = true;
      perPlatform.smartrecruiters!.exhausted = false;
      note("smartrecruiters", `SmartRecruiters search for "${cursor.role}" failed: ${String(error)}`);
    }
  };

  const workablePage = async (cursor: Cursor, page: number): Promise<void> => {
    if (atCap("workable", cursor.role)) {
      cursor.workable = false;
      return;
    }
    try {
      queries++;
      perPlatform.workable!.queries++;
      const payload = await timed(
        `${WORKABLE}?query=${cursor.term}${dayRange}${cursor.token ? `&pageToken=${encodeURIComponent(cursor.token)}` : ""}`,
      );
      const parsed = parseWorkable(payload);
      keep(parsed, "workable");
      cursor.token = typeof parsed.next === "string" ? parsed.next : null;
      if (!cursor.token) {
        cursor.workable = false;
        return;
      }
      if (page < MAX_VENDOR_PAGES - 1) return;
      cursor.workable = false;
      // Workable hands back a page token, so an unspent one at the cap is not an inference: there are demonstrably more results.
      perPlatform.workable!.exhausted = false;
      note(
        "workable",
        `Stopped at the ${MAX_VENDOR_PAGES}-page cap for "${cursor.role}" on Workable with a page token unspent; more results remain.`,
      );
    } catch (error) {
      cursor.workable = false;
      if (cancelled?.aborted) throw cancelled.reason;
      if (isAbortError(error)) {
        budgetStopped = true;
        return;
      }
      perPlatform.workable!.failed = true;
      perPlatform.workable!.exhausted = false;
      note("workable", `Workable search for "${cursor.role}" failed: ${String(error)}`);
    }
  };

  // The titles asked for are read page by page across all of them, so a third title is reached before a first title's second page; widened titles follow, a page at a time.
  const askedSet = new Set(asked.map((role) => role.toLowerCase()));
  // Only postings in the place asked for count, since find_jobs and the sweep drop the ones stated to be abroad.
  const judgePlace = locationJudge(input.location);
  const usable = (job: Job) => judgePlace?.(job.location, Boolean(job.remote)) !== "abroad";
  const distinctFound = () =>
    (input.group_requisitions === false ? dedupeExact(jobs) : dedupe(jobs)).filter(usable).length;
  const groups = [
    cursors.filter((c) => askedSet.has(c.role.toLowerCase())),
    cursors.filter((c) => !askedSet.has(c.role.toLowerCase())),
  ];
  rounds: for (const group of groups) {
    for (let page = 0; page < MAX_VENDOR_PAGES; page++) {
      for (const cursor of group) {
        if (!cursor.smartrecruiters && !cursor.workable) continue;
        if (outOfTime()) break rounds;
        if (page === 0 && queries >= maxQueries) {
          globalExhausted = false;
          const unsearched = cursors.filter((c) => !c.searched).map((c) => c.role);
          warnings.push(
            `Stopped after ${queries} requests, with ${unsearched.length} title(s) unsearched: ${unsearched.join(", ")}. ` +
              "Search for those titles on their own to cover them.",
          );
          break rounds;
        }
        if (cursor.smartrecruiters) await smartRecruitersPage(cursor, page);
        if (cursor.workable && !outOfTime()) await workablePage(cursor, page);
        // A role the budget interrupted part-way is not a role that was searched; counting it as one would understate what the caller is missing.
        if (page === 0 && !budgetStopped) cursor.searched = true;
      }
      // Enough is enough once the titles asked for are read through, or after any round of the widened ones, counting each posting once, since the indexes return the same postings under many titles; titles or pages still unread mean more may remain.
      if ((group === groups[1] || page === MAX_VENDOR_PAGES - 1) && distinctFound() >= limit * 2) {
        globalExhausted = globalExhausted && cursors.every((c) => c.searched && !c.smartrecruiters && !c.workable);
        break rounds;
      }
    }
  }
  const searchedRoles = cursors.filter((c) => c.searched).length;

  if (capStopped) {
    globalExhausted = false;
  }
  if (budgetStopped) {
    globalExhausted = false;
    warnings.push(
      `Stopped after ${now() - clockStart}ms of a ${input.budget_ms}ms budget, with ${searchTerms.length - searchedRoles} of ` +
        `${searchTerms.length} title(s) unsearched. Search for the missing titles on their own to cover them. This is a ` +
        "sample of the platform indexes, not a search of them.",
    );
  }

  if (deadlineTimer) clearTimeout(deadlineTimer);

  // A board named by a search is a board this tool can read directly for ever after, which is worth more than the postings that revealed it.
  const uniqueBoards = [...new Map(boards.map((b) => [`${b.source}:${b.token}`, b])).values()];
  if (uniqueBoards.length) record(uniqueBoards.map((b) => ({ ...b, name: "" })));

  const unique = input.group_requisitions === false ? dedupeExact(jobs) : dedupe(jobs);
  unique.sort((a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"));
  // The limit keeps postings in the place asked for ahead of those stated to be abroad, which find_jobs drops after, then the titles closest to those asked and the newest within each; what is kept stays newest first.
  const written = input.asked_roles ?? asked;
  const tierOf = new Map(
    unique.map((job) => [
      job,
      (usable(job) ? 0 : 10) + (roles.length ? titleTier(job.title, roles, written, searchTerms) : 0),
    ]),
  );
  const kept = new Set([...unique].sort((a, b) => tierOf.get(a)! - tierOf.get(b)!).slice(0, limit));
  // Pay, for the postings actually returned.
  const returned = unique.filter((job) => kept.has(job));
  const truncated = unique.length > returned.length;
  // Which platforms lost postings to the cut, so each leg answers for itself.
  const cutFrom = new Set(unique.filter((job) => !kept.has(job)).map((job) => job.source));
  if (truncated) {
    warnings.push(
      `Returned ${returned.length} of ${unique.length} matching postings from the platform indexes: the result limit cut the rest, keeping the closest titles and the newest of each. A higher limit returns more of them.`,
    );
  }
  if (returned.length) {
    const remaining = input.budget_ms === undefined ? undefined : Math.max(0, clockStart + input.budget_ms - now());
    if (remaining === 0) {
      warnings.push(
        "The time budget ended before salary enrichment could run. Returned postings were kept, but salary may not have been checked.",
      );
    } else {
      const enrichmentTimedOut = await withDeadline(remaining, async () => {
        await attachSalaries(returned);
        return currentDeadline()?.aborted === true;
      }).catch(() => true);
      if (enrichmentTimedOut) {
        warnings.push(
          "The time budget ended during salary enrichment. Returned postings were kept, but salary may not have been checked for every posting.",
        );
      }
    }
  }

  const elapsed = Date.now() - started;
  const exhausted = globalExhausted && Object.values(perPlatform).every((meta) => meta.exhausted);
  log.info("vendor search", {
    queries,
    jobs: unique.length,
    boards: uniqueBoards.length,
    elapsed_ms: elapsed,
    exhausted,
  });

  return {
    jobs: returned,
    boards: uniqueBoards,
    warnings,
    meta: {
      queries,
      platforms: [...platforms],
      elapsed_ms: elapsed,
      // Computed from the platforms rather than kept alongside them: a run is complete when nothing global stopped it and every platform read out.
      exhausted,
      matched: unique.length,
      returned: returned.length,
      truncated,
      // A budget or request-cap stop leaves every platform short; one platform's own cap or failure is its own.
      per_platform: Object.fromEntries(
        Object.entries(perPlatform).map(([platform, meta]) => [
          platform,
          { ...meta, exhausted: meta.exhausted && globalExhausted, truncated: cutFrom.has(platform as never) },
        ]),
      ),
    },
  };
}
