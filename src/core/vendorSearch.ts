import { httpText, isAbortError } from "./http.js";
import { jobId } from "./normalize.js";
import { classifyWorkplace } from "./location.js";
import { extractSalary } from "../enrich/salary.js";
import { widenRoles } from "./roleSynonyms.js";
import { dedupe } from "./dedupe.js";
import { titleMatches, smartRecruitersWorkplace, attachSalaries } from "./expandBoards.js";
import { currentDeadline, withDeadline } from "./deadline.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";
import type { Job } from "./types.js";

/**
 * The ATS platforms that do run a search across every company on them.
 *
 * The premise everywhere else here is that no such thing exists: each platform
 * publishes one board per company and nothing more, which is why a role can
 * only reach an ATS once something has revealed a board token. That premise is
 * true of Greenhouse, Lever, Ashby and Zoho. It is not true of SmartRecruiters
 * or Workable, both of which run a public, keyless, cross-company index — and
 * both hand back a publish timestamp from the platform itself.
 *
 * That makes this the cheapest discovery there is. One request answers "who is
 * hiring for this, anywhere on this platform, and when did they post it",
 * without a search engine in the path and without waiting for a crawler:
 * a posting 84 minutes old came back from the first query tried.
 *
 * SmartRecruiters goes further and names each company's board token, so a
 * keyword search doubles as board discovery — every hit teaches the catalog a
 * board it can read directly ever after. Workable names only a company UUID,
 * so it yields jobs but no boards, and pretending otherwise would produce
 * tokens that 404.
 */

/** Pages per platform per role. Each is 100 results, which is plenty deep. */
export const MAX_VENDOR_PAGES = 3;
/**
 * Total requests a search may make, across every role and both platforms.
 *
 * Widening is what makes this worth doing — "QA" also finds "SDET" and
 * "Software Engineer in Test" — but it turns one role into a dozen, and a
 * dozen roles times two platforms times three pages is seventy-two requests
 * for one question. The per-page caps bound depth; this bounds breadth.
 */
export const MAX_VENDOR_QUERIES = 24;
/**
 * Eight seconds, for callers that run inside a host's request deadline.
 *
 * MAX_VENDOR_QUERIES bounds the *count* of requests, which is not the same as
 * bounding the time they take: twenty-four requests against two endpoints that
 * have gone slow, at a 20s timeout with one retry each, is minutes. That is
 * fine for vendor_search, which is the whole of what the caller asked for, and
 * for deep_sweep, which is explicitly long-running — so both stay unbounded by
 * default. It is not fine inside find_jobs, where this leg is one of three and
 * an overrun returns nothing at all. Eight seconds sits just above the 6.3s a
 * widened two-platform search measured warm, so a healthy run finishes and a
 * sick one is cut off.
 */
export const VENDOR_BUDGET_MS = 8_000;

const SMARTRECRUITERS = "https://jobs.smartrecruiters.com/sr-jobs/search";
const WORKABLE = "https://jobs.workable.com/api/v1/jobs";

/** Cross-company index platforms vendorSearch can query. */
export const VENDOR_INDEX_PLATFORMS = ["smartrecruiters", "workable"] as const;
export type VendorIndexPlatform = (typeof VENDOR_INDEX_PLATFORMS)[number];

/** Which vendor indexes to query given a source filter. Empty sources = both. */
export function vendorPlatformsForSources(sources?: string[]): VendorIndexPlatform[] {
  if (!sources?.length) return [...VENDOR_INDEX_PLATFORMS];
  const allowed = new Set(sources);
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
  const content = Array.isArray(payload?.content) ? (payload.content as Array<Record<string, any>>) : [];
  const jobs: Job[] = [];
  const boards: BoardRef[] = [];
  const seenBoards = new Set<string>();

  for (const raw of content) {
    const applyUrl = canonicalSmartRecruitersUrl(typeof raw?.applyUrl === "string" ? raw.applyUrl : "");
    if (!applyUrl || !raw?.name) continue;

    const token = typeof raw?.company?.identifier === "string" ? raw.company.identifier : "";
    if (token && !seenBoards.has(token)) {
      seenBoards.add(token);
      boards.push({ source: "smartrecruiters", token });
    }

    const posted = typeof raw?.releasedDate === "string" ? raw.releasedDate : null;
    jobs.push({
      id: jobId(applyUrl),
      title: String(raw.name),
      company: String(raw?.company?.name ?? token ?? ""),
      location: srLocation(raw?.location),
      // `hybrid` is not remote, whatever a hopeful reader would like it to mean.
      remote: smartRecruitersWorkplace(raw?.location) === "remote",
      workplace: smartRecruitersWorkplace(raw?.location),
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
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function snippetFrom(html: unknown): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

export function parseWorkable(payload: Record<string, unknown>): ParsedPage {
  const list = Array.isArray(payload?.jobs) ? (payload.jobs as Array<Record<string, any>>) : [];
  const jobs: Job[] = [];

  for (const raw of list) {
    const url = typeof raw?.url === "string" ? raw.url : "";
    // Drafts are visible in the index and are not open jobs.
    if (!url || !raw?.title || (raw.state && raw.state !== "published")) continue;

    const posted = typeof raw?.created === "string" ? raw.created : null;
    // Workable's fields are `subregion` and `countryName`. Reading `region`
    // and `country` — keys it never sends — quietly reduced every location to
    // its city, and left the remote postings, which carry no city, with no
    // location at all.
    const location = [raw?.location?.city, raw?.location?.subregion, raw?.location?.countryName]
      .filter((p) => typeof p === "string" && p)
      .join(", ");

    jobs.push({
      id: jobId(url),
      title: String(raw.title),
      company: String(raw?.company?.title ?? ""),
      location,
      remote: raw?.workplace === "remote",
      // Workable publishes this three ways — "remote", "hybrid", "on_site" —
      // and only the first survived the boolean.
      workplace: classifyWorkplace(raw?.workplace, location),
      posted_at: posted,
      freshness_confidence: posted ? "high" : "low",
      source: "workable",
      apply_url: url,
      snippet: snippetFrom(raw?.description),
      // `snippetFrom` keeps the first 400 characters — the "About us" opening —
      // and pay is stated at the bottom of a description. The full text is in
      // this same payload, so reading it costs nothing.
      salary: extractSalary(fullText(raw?.description)) || null,
    });
  }

  // Only a company UUID is published, never the account slug a Workable board
  // is addressed by, so this platform yields jobs and no boards.
  return { jobs, boards: [], next: typeof payload?.nextPageToken === "string" ? payload.nextPageToken : null };
}

export interface VendorSearchInput {
  roles: string[];
  freshness_hours?: number;
  exclude?: string[];
  /**
   * When true, keep only remote postings; when false, keep only on-site ones.
   * Omit to keep both. Matches expand_boards and the catalog sweep leg.
   */
  remote?: boolean;
  limit?: number;
  /** When set, only query vendor indexes for these sources (smartrecruiters, workable). */
  sources?: string[];
  /** Match adjacent titles too. Default true, as everywhere else here. */
  widen_roles?: boolean;
  /**
   * Give up after this many milliseconds and return what has been found.
   *
   * Bounds two different things. No new request is started once the budget
   * cannot fit one, and a request already in flight is aborted when the budget
   * runs out — without the second, a single hung endpoint costs its whole
   * timeout past the deadline whatever the first check decided.
   *
   * Omit for no clock bound: only the request count.
   */
  budget_ms?: number;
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
    /** Per platform, because one can fail while the other answers. */
    per_platform: Partial<Record<VendorIndexPlatform, VendorPlatformMeta>>;
  };
}

/**
 * Searches every platform that publishes a cross-company index.
 *
 * Widened like everything else: employers name the same job many ways, and one
 * request per name is cheap here in a way it never is against a search engine.
 */
export async function vendorSearch(
  input: VendorSearchInput,
  deps: VendorSearchDeps = {},
): Promise<VendorSearchResult> {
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
  const roles = input.widen_roles === false ? asked : widenRoles(asked);
  const freshnessHours = input.freshness_hours ?? 24;
  const cutoff = now() - freshnessHours * 3600_000;
  const limit = Math.max(1, input.limit ?? 50);
  const platforms = vendorPlatformsForSources(input.sources);
  const searchSmartRecruiters = platforms.includes("smartrecruiters");
  const searchWorkable = platforms.includes("workable");

  const jobs: Job[] = [];
  const boards: BoardRef[] = [];
  const warnings: string[] = [];
  let queries = 0;
  let exhausted = true;
  let searchedRoles = 0;

  // Tracked per platform, because the aggregate hid the case that matters: SmartRecruiters failing while Workable answers.
  const perPlatform: Partial<Record<VendorIndexPlatform, VendorPlatformMeta>> = {};
  for (const platform of platforms) {
    perPlatform[platform] = { queries: 0, jobs: 0, exhausted: true, failed: false, warnings: [] };
  }
  const note = (platform: VendorIndexPlatform, warning: string) => {
    warnings.push(warning);
    perPlatform[platform]?.warnings.push(warning);
  };

  // The budget is two bounds, not one. This is the soft half: it decides
  // whether to *start* a request, asking whether the next one would fit rather
  // than noticing the overrun afterwards — checking after the fact means always
  // overrunning by one, and one request here can be a 20s timeout plus a retry.
  const clockStart = now();
  let slowestQuery = 0;
  let budgetStopped = false;

  // And this is the hard half: it ends a request already in flight, which is
  // the only thing that bounds an endpoint that has stopped answering
  // altogether. unref'd and cleared, so a search that finishes early never
  // holds the process open waiting for its own deadline.
  const deadline = input.budget_ms === undefined ? undefined : new AbortController();
  const deadlineTimer = deadline ? setTimeout(() => deadline.abort(), input.budget_ms) : undefined;
  deadlineTimer?.unref?.();

  const outOfTime = () => {
    if (input.budget_ms === undefined) return false;
    // Recorded rather than merely returned, so that a budget which stops the
    // last role's pages is reported as loudly as one that stops the first's.
    if (deadline?.signal.aborted || now() + slowestQuery > clockStart + input.budget_ms) {
      budgetStopped = true;
    }
    return budgetStopped;
  };
  const timed = async (url: string) => {
    const at = now();
    try {
      return await fetchJson(url, deadline?.signal);
    } finally {
      slowestQuery = Math.max(slowestQuery, now() - at);
    }
  };

  const keep = (parsed: ParsedPage, platform: VendorIndexPlatform) => {
    const before = jobs.length;
    // Boards first, and regardless of whether any posting matched: these
    // indexes search descriptions and company names too, so a hit may be the
    // wrong job at a company worth knowing about for ever after.
    boards.push(...parsed.boards);

    for (const job of parsed.jobs) {
      // The caller asked about titles. "Dynamics 365" matching bet365's
      // Customer Research Manager is the index doing its job and not ours.
      if (roles.length && !titleMatches(job.title, roles)) continue;
      const stamp = job.posted_at ? Date.parse(job.posted_at) : Number.NaN;
      // An undated posting is still an opening; it comes back flagged rather
      // than dropped, and only a *dated* one can be ruled out by the window.
      if (!Number.isNaN(stamp) && stamp < cutoff) continue;
      if (input.remote === false && job.remote) continue;
      if (input.remote === true && !job.remote) continue;
      const haystack = `${job.title} ${job.company}`.toLowerCase();
      if ((input.exclude ?? []).some((term) => term.trim() && haystack.includes(term.toLowerCase()))) continue;
      jobs.push(job);
    }
    const meta = perPlatform[platform];
    if (meta) meta.jobs += jobs.length - before;
  };

  for (const role of roles) {
    if (outOfTime()) break;
    if (queries >= MAX_VENDOR_QUERIES) {
      exhausted = false;
      warnings.push(
        `Stopped after ${queries} requests, with ${roles.length - roles.indexOf(role)} widened title(s) unsearched. ` +
          "Pass fewer roles, or widen_roles: false, to spend the budget where you want it.",
      );
      break;
    }
    const term = encodeURIComponent(role);

    if (searchSmartRecruiters) {
      // SmartRecruiters answers newest-first, so a page of results older than the
      // window means every page behind it is older still.
      for (let page = 0; page < MAX_VENDOR_PAGES && queries < MAX_VENDOR_QUERIES && !outOfTime(); page++) {
        try {
          queries++;
          perPlatform.smartrecruiters!.queries++;
          const parsed = parseSmartRecruiters(await timed(`${SMARTRECRUITERS}?keyword=${term}&limit=100&offset=${page * 100}`));
          if (!parsed.jobs.length) break;
          keep(parsed, "smartrecruiters");
        } catch (error) {
          // An abort here is the budget expiring mid-request, which the budget's
          // own warning already reports. Calling it a SmartRecruiters failure
          // would blame the platform for our deadline.
          if (isAbortError(error)) {
            budgetStopped = true;
            break;
          }
          perPlatform.smartrecruiters!.failed = true;
          perPlatform.smartrecruiters!.exhausted = false;
          note("smartrecruiters", `SmartRecruiters search for "${role}" failed: ${String(error)}`);
          break;
        }
      }
    }

    if (searchWorkable) {
      let token: string | null = null;
      for (let page = 0; page < MAX_VENDOR_PAGES && queries < MAX_VENDOR_QUERIES && !outOfTime(); page++) {
        try {
          queries++;
          perPlatform.workable!.queries++;
          const payload = await timed(`${WORKABLE}?query=${term}${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
          const parsed = parseWorkable(payload);
          keep(parsed, "workable");
          token = typeof parsed.next === "string" ? parsed.next : null;
          if (!token) break;
        } catch (error) {
          if (isAbortError(error)) {
            budgetStopped = true;
            break;
          }
          perPlatform.workable!.failed = true;
          perPlatform.workable!.exhausted = false;
          note("workable", `Workable search for "${role}" failed: ${String(error)}`);
          break;
        }
      }
    }

    // A role the budget interrupted part-way is not a role that was searched;
    // counting it as one would understate what the caller is missing.
    if (!budgetStopped) searchedRoles++;
    // Enough is enough, but it still means the remaining titles went unread.
    if (jobs.length >= limit * 2) {
      exhausted = exhausted && searchedRoles >= roles.length;
      break;
    }
  }

  if (budgetStopped) {
    exhausted = false;
    warnings.push(
      `Stopped after ${now() - clockStart}ms of a ${input.budget_ms}ms budget, with ${roles.length - searchedRoles} of ` +
        `${roles.length} title(s) unsearched. Raise budget_ms, or pass fewer roles, to search the rest. This is a ` +
        "sample of the platform indexes, not a search of them.",
    );
  }

  deadlineTimer && clearTimeout(deadlineTimer);

  // A board named by a search is a board this tool can read directly for ever
  // after, which is worth more than the postings that revealed it.
  const uniqueBoards = [...new Map(boards.map((b) => [`${b.source}:${b.token}`, b])).values()];
  if (uniqueBoards.length) record(uniqueBoards.map((b) => ({ ...b, name: "" })));

  const unique = dedupe(jobs);
  unique.sort((a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"));
  // Pay, for the postings actually returned.
  //
  // This leg never looked. SmartRecruiters' search payload carries no
  // description — and pay is only ever stated in one — so every posting it
  // found reported "salary not stated" no matter what the posting said. Its
  // own detail endpoint takes no batch and has no bulk feed, so the only route
  // is one request per posting, and it runs on the returned slice alone.
  //
  // Under a clock, like the sweep's: each lookup catches its own failure, so a
  // deadline reached mid-pass costs pay, never postings.
  const returned = unique.slice(0, limit);
  if (returned.length) {
    const remaining = input.budget_ms === undefined
      ? undefined
      : Math.max(0, clockStart + input.budget_ms - now());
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
  log.info("vendor search", { queries, jobs: unique.length, boards: uniqueBoards.length, elapsed_ms: elapsed, exhausted });

  return {
    jobs: returned,
    boards: uniqueBoards,
    warnings,
    meta: {
      queries,
      platforms: [...platforms],
      elapsed_ms: elapsed,
      exhausted,
      // A budget or request-cap stop leaves every platform short, not just the one that happened to be running when it hit.
      per_platform: Object.fromEntries(
        Object.entries(perPlatform).map(([platform, meta]) => [
          platform,
          { ...meta, exhausted: meta.exhausted && exhausted },
        ]),
      ),
    },
  };
}
