import { setTimeout as delay } from "node:timers/promises";
import { catalogSliceRows, loadCatalog } from "./catalog.js";
import { expandBoards, attachSalaries, boardFromUrl, enrichableCopy } from "./expandBoards.js";
import { widenRoles, roleFamily, type RoleBreadth } from "./roleSynonyms.js";
import { dedupe } from "./dedupe.js";
import { boardsForFamily, recordFamilyMatches } from "./familyMemory.js";
import { industriesForFamily } from "./roleIndustries.js";
import { orderSweepSlice, toBoardRefs } from "./sweepOrder.js";
import { log } from "../log.js";
import { mergeSkipped, type SkippedBoard } from "./skippedBoards.js";
import { GOHIRE_SITEMAP, goHireBoardsToSkip, parseGoHireSitemap } from "./gohire.js";
import { httpFetch } from "./http.js";
import { currentDeadline, withAbortSignal, withDeadline } from "./deadline.js";
import type { CatalogRow } from "./catalog.js";
import type { BoardRef } from "./expandBoards.js";
import type { Job } from "./types.js";
import type { SweepFilterContract } from "./sweepFilterContract.js";

/**
 * Reads the catalog a page at a time, expanding each page, until the budget is
 * spent.
 *
 * A single capped page is not a search. Second Nature's board sits at index 472
 * of the Ashby US software slice, so a cap-50 first page misses it and ten pages
 * find it — that gap is the whole argument for paging rather than filtering
 * harder. But paging without a stop condition is a crawl, and this runs inside
 * a host's request deadline, which is what made find_jobs unusable in the first
 * place: it timed out at 120 seconds under a scraping provider.
 *
 * So the sweep is bounded three ways, and stops at whichever comes first:
 * enough jobs, the time budget, or the end of the slice. It always reports
 * which, because "we read 50 of 2,477 boards" and "there are no QA jobs" are
 * very different statements and only one of them is true.
 */
export const CATALOG_SWEEP_PAGE = 50;
/**
 * Twelve seconds. Chosen against the deadline rather than the work: a host
 * request has tens of seconds, search already spends most of them, and a sweep
 * that overruns returns nothing at all. Two to three pages fit in it on a warm
 * network, which is 100-150 boards read that search never revealed.
 */
export const CATALOG_SWEEP_BUDGET_MS = 12_000;
/** The CLI's bounded `bjs sweep`: a terminal has no host deadline, so it reads for a minute. */
export const CLI_SWEEP_BUDGET_MS = 60_000;
/**
 * Warnings kept. A sweep is thousands of pages and most of them have something
 * to say about an unreachable board; all of them together is a leak and a
 * response nobody reads.
 */
export const MAX_SWEEP_WARNINGS = 50;

export interface CatalogSweepInput {
  roles: string[];
  /**
   * Read every board in the slice, ignoring the time budget and the job count.
   *
   * The budgeted sweep is a sample, and says so. This is the other mode: the
   * whole catalog, however long it takes. It belongs to a command someone runs
   * and watches, not to a request with a deadline — a hundred and twenty-six
   * thousand boards is not an answer anyone gets inside an MCP call.
   */
  exhaustive?: boolean;
  /** Pages read at once. Each page is its own expand_boards call. */
  concurrency?: number;
  /** Where to start, so an interrupted sweep need not begin again. */
  start_offset?: number;
  /**
   * How stale a board may be before it is read again. Default thirty minutes.
   *
   * A sweep is a snapshot taken over an hour, so insisting every board is live
   * is a promise it cannot keep anyway — and without reuse a second search for
   * a different role costs the whole hour again, to re-download boards whose
   * postings are already in memory and hold every title either search matches.
   */
  max_age_ms?: number;
  sources?: string[];
  /**
   * Plain location term for the Wellfound browse leg.
   *
   * The catalog itself slices by country and ignores this, but it has to live
   * on the stored input rather than in a runner closure: two sweeps that differ
   * only by location are different sweeps, and an identity key that cannot see
   * it hands the second caller the first one's results.
   */
  location?: string;
  country?: string;
  industry?: string;
  /** Keep boards with no recorded country or industry when either filter is set. Default true, because a sweep is for reach. */
  include_unclassified?: boolean;
  freshness_hours?: number;
  exclude?: string[];
  remote?: boolean;
  limit?: number;
  budget_ms?: number;
  /** Match adjacent titles too. Default false here: a sweep is expensive and
   * a widened role multiplies what counts as a match. */
  widen_roles?: boolean;
  /** Passed through to expand_boards: "near" or "broad". See RoleBreadth. */
  role_breadth?: RoleBreadth;
  /** The titles the caller wrote before the sweep widened them, which the index and browse legs always query. */
  asked_roles?: string[];
  /** What the sweep honors vs plan_search fields left to web searches. */
  filter_contract?: SweepFilterContract;
}

/** Injected so the budget loop can be tested without a network or a clock. */
export interface CatalogSweepDeps {
  expand?: (input: { boards: Array<{ source: string; token: string }>; roles: string[] }) => Promise<{
    jobs: Job[];
    warnings: string[];
    throttled?: Record<string, number>;
    throttled_boards?: Array<{ source: string; token: string }>;
    boards?: Array<{ source: string; token: string; reachable: boolean }>;
    /** Boards that answered but were read only in part. */
    partial?: Array<{ source: string; token: string; reason: string }>;
    /** Boards dropped before any request was made. */
    rejected?: Array<{ source: string; token: string; reason: "unconfirmed_host" | "excluded" }>;
  }>;
  /** Hands over a reader of the boards skipped so far, so a sweep cancelled or failed midway can still list them. */
  onSkipped?: (read: () => SkippedBoard[]) => void;
  now?: () => number;
  /** Waits out the pause before refused boards are read again. Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Called as each job is found, so a long sweep can be watched. */
  onJob?: (job: Job) => void;
  /** A job already passed to onJob changed in place, such as pay found by the final pass. */
  onRevise?: (job: Job) => void;
  /** Called after each page, and through the retry and pay passes that follow the first pass, which `phase` names. */
  onProgress?: (progress: {
    boards_read: number;
    slice_total: number;
    jobs: number;
    phase?: string;
    throttled?: Record<string, number>;
    /** Where `start_offset` resumes a stopped sweep without skipping a board: every page before it has finished. */
    resume_offset?: number;
  }) => void;
  /**
   * Called for every warning as it is raised, rather than only in the result.
   *
   * A background sweep hands its result back after an hour or two, which is
   * long past the moment a warning was worth having: "the cross-company index
   * leg failed" explains a quiet status bar while it is quiet, and explains
   * nothing at all once the run is over.
   */
  onWarning?: (warning: string) => void;
  // Cancels a background sweep and every network request it has in flight.
  signal?: AbortSignal;
  /**
   * The industries this family concentrates in. Injected for tests, and for the
   * benchmark: turning one signal off is the only way to measure what it is
   * worth, and the default is a pure function with no seam of its own.
   */
  industriesForFamily?: (family: string | null) => Set<string>;
  /** Notes which boards carried a role of this family. Injected for tests. */
  recordFamily?: (boards: BoardRef[], family: string | null) => void;
  /** The boards already known to carry this family. Injected for tests. */
  knownForFamily?: (family: string | null) => Set<string>;
  /** GoHire's sitemap text, or null when it cannot be read. Injected for tests. */
  goHireSitemap?: () => Promise<string | null>;
}

/** GoHire's sitemap, or null when it cannot be read, in which case every GoHire board is opened. */
async function readGoHireSitemap(): Promise<string | null> {
  try {
    // A short leash of its own, no retry: a failed download only means every GoHire board is opened.
    const response = await httpFetch(GOHIRE_SITEMAP, { timeoutMs: 15_000, retries: 0 });
    return response.ok ? (await response.text()).slice(0, 20_000_000) : null;
  } catch (error) {
    log.info("gohire sitemap unread", { error: String(error) });
    return null;
  }
}

export interface CatalogSweepResult {
  jobs: Job[];
  warnings: string[];
  /** Each board with no full read, and why, so a caller can list or retry them rather than only count them. */
  skipped: SkippedBoard[];
  meta: {
    boards_read: number;
    slice_total: number;
    pages: number;
    /** True only when the whole filtered slice was read. */
    exhausted: boolean;
    /**
     * Boards refused with HTTP 429, per platform, across the whole sweep.
     *
     * `boards_read` counts them, because they were read at — a refusal costs a
     * request like any other. Without this a sweep that tripped a platform's
     * limit reports a fraction of it as though that were its contents, which is
     * the one thing this tool must not do.
     */
    throttled?: Record<string, number>;
    /** Boards that were refused with HTTP 429, then answered when read again after a pause, per platform. */
    throttle_recovered?: Record<string, number>;
    /** Boards on pages that failed outright; counted in boards_read because they were attempted, but nothing was learned about them. */
    boards_failed?: number;
    /** Boards whose own read was refused or broken (a 403, a 404, an unparseable page), after any retries; attempted, so counted in boards_read, but unread. */
    boards_unreadable?: number;
    /** Boards rejected before reading because their host could not be confirmed public; attempted, so counted in boards_read, but unread. */
    boards_unconfirmed?: number;
    /** Boards that answered, including those with no postings. */
    boards_answered?: number;
    /** Boards that answered but were read only in part, so postings on them are missing. */
    boards_partial?: number;
    /** Why a budgeted sweep stopped before reading its whole slice: it had enough jobs, or its clock ran out. */
    stopped_by?: "enough" | "budget";
    elapsed_ms: number;
  };
}

/** The size of the slice a sweep would read, and how many of those boards are in it only because they have no recorded country or industry. */
export interface SweepSlicePreview {
  boards: number;
  unclassified: number;
  include_unclassified: boolean;
}

/** Counts a sweep's slice before it starts, so the caller learns its size and its unknowns up front. */
export function sweepSlicePreview(
  input: Pick<CatalogSweepInput, "sources" | "country" | "industry" | "include_unclassified" | "roles">,
  catalog: CatalogRow[] = loadCatalog(),
): SweepSlicePreview {
  const include = input.include_unclassified ?? true;
  const filter = { sources: input.sources, country: input.country, industry: input.industry, allow_unfiltered: true };
  const strict = catalogSliceRows({ ...filter, include_unclassified: false }, catalog).length;
  const boards = include ? catalogSliceRows({ ...filter, include_unclassified: true }, catalog).length : strict;
  return { boards, unclassified: boards - strict, include_unclassified: include };
}

/** How many times an exhaustive sweep goes back for boards a platform refused. */
const SWEEP_RETRY_ROUNDS = 2;

/** How long the retry rounds may take in all: twenty thousand refused boards read fifty at a time ran past two hours for 83 more jobs. */
function retryBudgetMs(): number {
  const raw = Number(process.env.BJS_SWEEP_RETRY_BUDGET_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 20 * 60_000;
}

/** The pause before each retry round, long enough for a platform's rate window to roll over. */
function retryPauseMs(): number {
  const raw = Number(process.env.BJS_SWEEP_RETRY_PAUSE_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 60_000;
}

/** Boards taken one platform at a time in turn, each platform's own order kept, so a retry page is not all one host that is still cooling off. */
function interleaveBySource(boards: BoardRef[]): BoardRef[] {
  const queues = new Map<string, BoardRef[]>();
  for (const board of boards) {
    const queue = queues.get(board.source);
    if (queue) queue.push(board);
    else queues.set(board.source, [board]);
  }
  const out: BoardRef[] = [];
  for (let at = 0; out.length < boards.length; at++) {
    for (const queue of queues.values()) if (at < queue.length) out.push(queue[at]!);
  }
  return out;
}

/** How many jobs the final pay pass checks between progress updates. */
const PAY_PROGRESS_SLICE = 250;

export async function catalogSweep(
  input: CatalogSweepInput,
  catalog: CatalogRow[] = loadCatalog(),
  deps: CatalogSweepDeps = {},
): Promise<CatalogSweepResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const budget = input.budget_ms ?? CATALOG_SWEEP_BUDGET_MS;
  const wanted = Math.max(1, input.limit ?? 25);
  const filter = {
    sources: input.sources,
    country: input.country,
    industry: input.industry,
    limit: CATALOG_SWEEP_PAGE,
    // A sweep is for reach: excluding a third of the catalog because a board list did not record an industry is the opposite of the point, unless the caller asks for a strict slice.
    include_unclassified: input.include_unclassified ?? true,
    // The guard exists to stop a caller paging a whole platform by accident.
    // This is not an accident: it is bounded by a clock and a job count.
    allow_unfiltered: true,
  };

  const expand =
    deps.expand ??
    (async ({ boards, roles }) => {
      const refusedBoards: BoardRef[] = [];
      const result = await expandBoards({
        onThrottled: (board) => refusedBoards.push(board),
        boards: boards as Array<{ source: never; token: string }>,
        max_age_ms: input.max_age_ms ?? 30 * 60_000,
        // Already resolved once below, so expand_boards must not widen again: a second pass turned "QA Engineer" into general software titles, and a literal sweep matched SDET.
        roles,
        widen_roles: false,
        // The titles the caller wrote, which the roles above no longer show once this sweep has widened them itself, as find_jobs has it do.
        asked_roles: input.asked_roles ?? input.roles,
        freshness_hours: input.freshness_hours,
        exclude: input.exclude,
        remote: input.remote,
        role_breadth: input.role_breadth,
        // An exhaustive sweep takes no limit at all. It used to pass
        // max(wanted * 2, 50), so a sweep asked for everything still capped
        // each page of fifty boards at fifty jobs and dropped the rest without
        // a word — the sweep's own ceiling, invisible beneath expand_boards'.
        limit: input.exhaustive ? 0 : Math.max(wanted * 2, CATALOG_SWEEP_PAGE),
        // Deferred, not skipped: most of what a page finds is discarded by
        // the next one's ranking, so buying its pay would answer for jobs
        // nobody sees. The survivors are enriched below, once.
        defer_salary: true,
        // The stream and find_jobs check each requisition, so the reader must not fold them under one label first.
        group_requisitions: false,
      });
      return {
        jobs: result.jobs,
        warnings: result.warnings,
        throttled: result.meta.boards_throttled,
        throttled_boards: refusedBoards,
        boards: result.meta.boards,
        partial: result.meta.boards_partial,
        rejected: result.meta.boards_rejected,
      };
    });

  // Widening is off by default here, unlike expand_boards: a sweep already
  // costs thousands of requests, and a widened role multiplies what counts as
  // a match rather than what is fetched.
  const sweepRoles = input.widen_roles ? widenRoles(input.roles, input.role_breadth ?? "broad") : input.roles;

  const jobs: Job[] = [];
  const warnings: string[] = [];
  /**
   * Keeps a warning and says it out loud at the same time.
   *
   * A sweep of the whole catalog runs for an hour or two behind a poll, so a
   * warning that only appears in the returned result appears long after it
   * could have been acted on. Everything here goes both places.
   */
  const emit = (warning: string) => {
    warnings.push(warning);
    deps.onWarning?.(warning);
  };
  let pagesRead = 0;
  let boardsRead = 0;
  let dropped = 0;
  const throttled: Record<string, number> = {};
  /** The refused boards by key, so an exhaustive sweep can go back for them once the platform has had a pause. */
  const refused = new Map<string, BoardRef>();
  const recovered: Record<string, number> = {};
  /** How long a page has taken, so the budget can stop before overrunning. */
  let slowestPage = 0;
  let exhausted = false;
  let stop = false;
  let stoppedBy: "enough" | "budget" | undefined;

  // The family a sweep is for, and the boards already known to carry it. Those
  // are read first: a sweep that stops early then stops having read the boards
  // most likely to answer, rather than an arbitrary first fifty.
  // Every family the caller asked about, not just the first one.
  //
  // A sweep is given the widened role list, and asking for a Software Engineer
  // and a Registered Nurse together spans three families. Keying the ordering
  // on `roles[0]` ordered the whole sweep towards one of them: measured on the
  // shipped catalog, that pairing read *zero* healthcare boards in its first
  // five thousand, where plain catalog order would have reached 107 in the
  // first thousand. Ordering for one role at the expense of another is worse
  // than not ordering at all, and this became true only when the industry hint
  // arrived — family memory is usually empty, so keying it on one role cost
  // nothing visible before.
  const families = [...new Set(input.roles.map((role) => roleFamily(role)).filter((f): f is string => Boolean(f)))];
  // No family, no reordering — whatever a lookup might return. A role nothing
  // recognises has no boards known to carry it, and inventing an order from
  // some other family's memory would be worse than catalog order.
  const lookupKnown = deps.knownForFamily ?? ((f: string | null) => boardsForFamily(f));
  const known = new Set<string>();
  for (const f of families) for (const board of lookupKnown(f)) known.add(board);
  const record = deps.recordFamily ?? ((b: BoardRef[], f: string | null) => recordFamilyMatches(b, f));

  // The whole slice up front, in memory and off the network, so it can be put
  // in a useful order before any of it is read. Ordering one page at a time
  // would only shuffle within a page — a known board on page three still waits
  // for pages one and two.
  //
  // In one call, not a page at a time. Paging costs a filter of the whole
  // 126,000-row catalog per page, so asking for a 48,000-board slice fifty at a
  // time was 967 filters and 42 seconds — spent before a single board was read,
  // and charged to the same budget, which then stopped the sweep at zero pages
  // and reported the slice as empty.
  const everyBoard = catalogSliceRows(filter, catalog);
  const total = everyBoard.length;

  // Two signals, neither of them a filter: boards this family has been seen on,
  // and the industries it concentrates in. See sweepOrder.ts for the third that
  // was measured and removed.
  const lookupIndustries = deps.industriesForFamily ?? industriesForFamily;
  // The union, so every family asked about is read early. Many unrelated
  // families widen the tier until it says little — but a large tier is only
  // catalog order over more boards, whereas one family's tier is the others
  // pushed behind it.
  const industries = new Set<string>();
  for (const f of families) for (const industry of lookupIndustries(f)) industries.add(industry);
  const sweepOrder = toBoardRefs(orderSweepSlice(everyBoard, { known, industries }));

  // Said out loud, because it is the difference between a sweep that finds
  // something in seconds and one that reads for an hour first, and nothing else
  // in the run reveals which happened. An unrecognised title is not an error —
  // every board is still read — but the caller can fix it in a way we cannot.
  if (!families.length && total) {
    emit(
      `"${input.roles[0] ?? ""}" did not match a known role family, so the catalog is being read in its ` +
        "shipped order rather than most-likely-first. Every board is still read; the first match just " +
        "takes longer to reach. A more conventional title for the same work orders the slice.",
    );
  }

  // GoHire refuses a sweep that opens every board, and its one sitemap lists every job's title: a board whose company lists none that match is not opened.
  let goHireSkip = new Set<string>();
  // A full sweep or the CLI's minute: find_jobs' 12-second sample opens a few pages and would spend its clock on the download.
  if (
    (input.exhaustive || budget >= CLI_SWEEP_BUDGET_MS) &&
    sweepRoles.length &&
    everyBoard.some((row) => row.source === "gohire")
  ) {
    // Under the sweep's cancellation and its own deadline, so cancel_sweep stops it and a slow host cannot hold the sweep past its budget.
    const sitemap = await withAbortSignal(deps.signal, () =>
      withDeadline(input.exhaustive ? undefined : budget, () => (deps.goHireSitemap ?? readGoHireSitemap)()),
    );
    if (deps.signal?.aborted) throw deps.signal.reason;
    // Names are judged unique against the whole list, never the filtered slice.
    if (sitemap) goHireSkip = goHireBoardsToSkip(everyBoard, parseGoHireSitemap(sitemap), sweepRoles, catalog);
    if (goHireSkip.size) {
      emit(
        `GoHire's job list showed no matching title at ${goHireSkip.size} GoHire board(s), so they were not opened. ` +
          "Boards it could not place were read as usual.",
      );
    }
  }

  const pages: BoardRef[][] = [];
  for (let at = Math.max(0, input.start_offset ?? 0); at < sweepOrder.length; at += CATALOG_SWEEP_PAGE) {
    pages.push(sweepOrder.slice(at, at + CATALOG_SWEEP_PAGE));
  }

  /** Keeps a page's jobs and warnings, and remembers which boards carried a match. */
  const absorb = (result: { jobs: Job[]; warnings: string[] }, ordered: BoardRef[]) => {
    // A board that carried this kind of role is worth reading first next time: the board, the family and the date, nothing about the posting.
    const inPage = new Set(ordered.map((b) => `${b.source}:${b.token}`));
    // Grouped by the matched posting's family, not the sweep's, or a multi-family sweep tells a later nurse search that a software company carries nursing roles.
    const matched = new Map<string | null, Map<string, BoardRef>>();
    for (const job of result.jobs) {
      // Read the board back out of the apply URL; matching a token as a substring credited one board with the whole platform's postings ("ashby" is in every ashbyhq.com URL).
      const ref = boardFromUrl(job.apply_url);
      if (!ref || !inPage.has(`${ref.source}:${ref.token}`)) continue;
      // The posting names the family better than the query; an unrecognised title falls back to a single-family sweep's family, and a multi-family sweep records nothing rather than guessing.
      const jobFamily = roleFamily(job.title) ?? (families.length === 1 ? families[0]! : null);
      const forFamily = matched.get(jobFamily) ?? new Map<string, BoardRef>();
      forFamily.set(`${ref.source}:${ref.token}`, ref);
      matched.set(jobFamily, forFamily);
    }
    for (const [jobFamily, boards] of matched) {
      if (boards.size) record([...boards.values()], jobFamily);
    }
    for (const job of result.jobs) {
      jobs.push(job);
      deps.onJob?.(job);
    }
    for (const warning of result.warnings) {
      if (warnings.length >= MAX_SWEEP_WARNINGS) {
        dropped++;
        continue;
      }
      emit(warning);
    }
  };

  let boardsFailed = 0;
  const failedBoards: Array<{ source: string; token: string }> = [];
  // Per board, settled after retries: a board refused with 429 that later answers moves to answered, one later refused outright to unreadable.
  const answeredBoards = new Set<string>();
  const unreadableBoards = new Set<string>();
  const partialBoards = new Set<string>();
  const rejectedBoards = new Map<string, SkippedBoard>();
  const settle = (result: {
    boards?: Array<{ source: string; token: string; reachable: boolean }>;
    throttled_boards?: Array<{ source: string; token: string }>;
    partial?: Array<{ source: string; token: string }>;
    rejected?: Array<{ source: string; token: string; reason: "unconfirmed_host" | "excluded" }>;
  }) => {
    for (const board of result.partial ?? []) partialBoards.add(`${board.source}:${board.token}`);
    for (const board of result.rejected ?? []) rejectedBoards.set(`${board.source}:${board.token}`, { ...board });
    const stillRefused = new Set((result.throttled_boards ?? []).map((ref) => `${ref.source}:${ref.token}`));
    for (const board of result.boards ?? []) {
      const key = `${board.source}:${board.token}`;
      if (stillRefused.has(key)) continue;
      if (board.reachable) {
        answeredBoards.add(key);
        unreadableBoards.delete(key);
      } else unreadableBoards.add(key);
    }
  };
  const fromKey = (key: string) => {
    const at = key.indexOf(":");
    return { source: key.slice(0, at), token: key.slice(at + 1) };
  };
  /** Every board with no full read so far, under its most serious reason. */
  const skippedSoFar = () =>
    mergeSkipped([
      ...[...refused.values()].map((ref) => ({
        source: ref.source,
        token: ref.token,
        reason: "rate_limited" as const,
      })),
      ...[...unreadableBoards].map((key) => ({ ...fromKey(key), reason: "unreadable" as const })),
      ...failedBoards.map((ref) => ({ source: ref.source, token: ref.token, reason: "failed_page" as const })),
      ...rejectedBoards.values(),
      ...[...partialBoards].map((key) => ({ ...fromKey(key), reason: "partial" as const })),
    ]);
  deps.onSkipped?.(skippedSoFar);
  // The boards still refused travel with each update, so a sweep cancelled mid-retry can say how many it never read.
  // Pages finish out of order, so the safe place to resume is the first page not yet finished.
  const finishedPages = new Set<number>();
  let unfinishedPage = 0;
  const firstOffset = Math.max(0, input.start_offset ?? 0);
  const progress = (phase?: string) =>
    deps.onProgress?.({
      boards_read: boardsRead,
      slice_total: total,
      jobs: jobs.length,
      resume_offset: Math.min(sweepOrder.length, firstOffset + unfinishedPage * CATALOG_SWEEP_PAGE),
      ...(phase ? { phase } : {}),
      ...(Object.keys(throttled).length ? { throttled: { ...throttled } } : {}),
    });
  let nextPage = 0;
  const worker = async () => {
    for (;;) {
      if (stop || deps.signal?.aborted) return;
      const index = nextPage++;
      if (index >= pages.length) return;
      const ordered = pages[index]!;
      if (!ordered.length) return;

      // Checking the clock only after a page means always overrunning by one,
      // and a page is fifty boards. If the last page would not have fitted,
      // this one will not either.
      const pageStarted = now();
      if (!input.exhaustive && pageStarted + slowestPage > started + budget) {
        stop = true;
        stoppedBy ??= "budget";
        return;
      }

      // The boards this page asks; ordered still drives progress and resume offsets.
      const toRead = goHireSkip.size ? ordered.filter((b) => !goHireSkip.has(`${b.source}:${b.token}`)) : ordered;
      try {
        const result = toRead.length
          ? await expand({ boards: toRead, roles: sweepRoles })
          : { jobs: [], warnings: [], boards: [], throttled: {}, throttled_boards: [], partial: [] };
        for (const [source, count] of Object.entries(result.throttled ?? {})) {
          throttled[source] = (throttled[source] ?? 0) + count;
        }
        for (const ref of result.throttled_boards ?? []) refused.set(`${ref.source}:${ref.token}`, ref as BoardRef);
        settle(result);
        absorb(result, toRead);
      } catch (error) {
        if (deps.signal?.aborted) throw deps.signal.reason;
        // One bad page is not a reason to abandon the pages behind it.
        emit(`Catalog page ${index + 1} could not be expanded: ${String(error)}`);
        boardsFailed += toRead.length;
        for (const ref of toRead) failedBoards.push(ref);
      }
      pagesRead++;
      boardsRead += ordered.length;
      finishedPages.add(index);
      while (finishedPages.has(unfinishedPage)) unfinishedPage++;
      slowestPage = Math.max(slowestPage, now() - pageStarted);
      progress();

      if (input.exhaustive) continue;
      // A budgeted sweep is a sample: it stops when it has enough, or when the
      // clock says the caller's deadline is closer than the next page.
      // Counted as the caller will see them, one company's requisitions for one title as one, so a board with 25 openings of one title cannot pass for 25 results.
      const enough = dedupe(jobs).length >= wanted;
      if (enough || now() - started >= budget) {
        stop = true;
        stoppedBy ??= enough ? "enough" : "budget";
        return;
      }
    }
  };

  const workers = Math.max(1, Math.min(input.concurrency ?? 1, 16));
  // The budget's hard half. The page check above decides whether to *start* a
  // page; this ends the reads inside one that is already running, which is the
  // only thing that bounds a board that has stopped answering — a page is fifty
  // boards, and one of them hanging costs its whole timeout past the deadline
  // however carefully the page was chosen. An exhaustive sweep keeps no clock
  // at all: that mode exists precisely to ignore one.
  //
  // Ambient rather than passed, because expandBoards reaches the network
  // through forty-odd per-platform readers. See deadline.ts.
  await withAbortSignal(deps.signal, () =>
    // What is left of the budget, so time spent before the first page (the GoHire sitemap) is not granted again.
    withDeadline(input.exhaustive ? undefined : Math.max(0, started + budget - now()), () =>
      Promise.all(Array.from({ length: workers }, () => worker())),
    ),
  );
  // Whether every board was attempted is its own fact: a sweep that met its target on the last page still read the whole slice.
  if (boardsRead >= total - (input.start_offset ?? 0)) exhausted = true;

  // An exhaustive sweep goes back for refused boards after a pause; a budgeted one is a sample under the caller's clock and does not.
  let retryRounds = 0;
  if (input.exhaustive && refused.size && !deps.signal?.aborted) {
    const wait = deps.sleep ?? ((ms: number) => delay(ms, undefined, { signal: deps.signal }));
    const retryEnds = now() + retryBudgetMs();
    await withAbortSignal(deps.signal, async () => {
      for (let round = 1; round <= SWEEP_RETRY_ROUNDS && refused.size && now() < retryEnds; round++) {
        retryRounds = round;
        const batch = interleaveBySource([...refused.values()]);
        const retrying = (done: number) =>
          progress(`retrying ${done} of ${batch.length} rate-limited boards, round ${round}`);
        retrying(0);
        await wait(retryPauseMs() * round);
        // Each board stays in refused until its own retry settles, so a sweep cancelled mid-retry still lists it.
        // One page at a time: these are exactly the platforms that refused concurrency.
        for (let at = 0; at < batch.length; at += CATALOG_SWEEP_PAGE) {
          if (deps.signal?.aborted) return;
          // Out of retry time: the boards not yet asked again stay refused and are reported as unread.
          if (now() >= retryEnds) {
            emit(
              `Stopped retrying rate-limited boards after ${Math.round(retryBudgetMs() / 60_000)} minutes, with ${batch.length - at} not read again.`,
            );
            return;
          }
          if (at) retrying(at);
          const ordered = batch.slice(at, at + CATALOG_SWEEP_PAGE);
          try {
            const result = await expand({ boards: ordered, roles: sweepRoles });
            const again = new Set((result.throttled_boards ?? []).map((ref) => `${ref.source}:${ref.token}`));
            const answered = result.boards?.filter((b) => b.reachable).map((b) => `${b.source}:${b.token}`);
            for (const ref of ordered) {
              const key = `${ref.source}:${ref.token}`;
              if (again.has(key)) continue;
              refused.delete(key);
              if (!answered || answered.includes(key)) {
                recovered[ref.source] = (recovered[ref.source] ?? 0) + 1;
              }
              throttled[ref.source] = (throttled[ref.source] ?? 1) - 1;
              if (throttled[ref.source]! <= 0) delete throttled[ref.source];
            }
            settle(result);
            absorb(result, ordered);
          } catch (error) {
            if (deps.signal?.aborted) throw deps.signal.reason;
            emit(`A retry of ${ordered.length} refused board(s) could not be expanded: ${String(error)}`);
          }
        }
      }
    });
  }

  if (!total) {
    emit(
      "The board catalog holds nothing matching that filter, so this run depends entirely on search. " +
        "The catalog is a partial list of employers; that is not evidence nobody is hiring.",
    );
  } else if (!pagesRead) {
    // These were the same warning until a slow slice made the difference
    // visible: a run that spent its whole budget before reading a board
    // reported the catalog as empty, which is a claim about the world rather
    // than about this run, and the opposite of true.
    emit(
      `The time budget ran out before any of the ${total} matching board(s) could be read. ` +
        "Nothing here is evidence about those boards — run a full sweep to read the whole " +
        "slice with no clock (full_sweep: true over MCP, `bjs sweep --all` on the command line), or narrow the slice.",
    );
  } else if (!exhausted && stoppedBy === "enough") {
    emit(
      `Read ${boardsRead} of ${total} catalogued board(s) and stopped once it had the ${wanted} job(s) asked for. ` +
        "The rest were not looked at — for all of them run a full sweep (full_sweep: true over MCP, `bjs sweep --all` on the command line).",
    );
  } else if (!exhausted) {
    emit(
      `Read ${boardsRead} of ${total} catalogued board(s) before the budget ran out. ` +
        "The rest were not looked at — this is a sample of the catalog, not a search of it. " +
        "For all of them run a full sweep (full_sweep: true over MCP, `bjs sweep --all` on the command line); " +
        "the default clock is 12s, which is two or three pages.",
    );
  }

  if (dropped) {
    emit(`… and ${dropped} more warning(s) from boards that could not be read, not kept.`);
  }

  // Said once for the run, not once per page. A page-level warning is capped at
  // fifty and never adds up, so nothing anywhere told a caller that a platform
  // had refused four hundred boards.
  const refusedTotal = Object.values(throttled).reduce((a, b) => a + b, 0);
  if (refusedTotal) {
    const byPlatform = Object.entries(throttled)
      .sort((a, b) => b[1] - a[1])
      .map(([source, count]) => `${source} ${count}`)
      .join(", ");
    emit(
      `${refusedTotal} board(s) were refused with HTTP 429 during this sweep (${byPlatform})` +
        (retryRounds ? `, even after ${retryRounds} retry round(s) with a pause before each` : "") +
        ". Those boards are fine — this run asked too fast — but their postings are missing here. " +
        "Treat those platforms as sampled rather than read, and sweep them again after a pause.",
    );
  }
  const recoveredTotal = Object.values(recovered).reduce((a, b) => a + b, 0);
  if (recoveredTotal) {
    const byPlatform = Object.entries(recovered)
      .sort((a, b) => b[1] - a[1])
      .map(([source, count]) => `${source} ${count}`)
      .join(", ");
    emit(
      `${recoveredTotal} board(s) refused with HTTP 429 were read again after a pause, and answered (${byPlatform}). ` +
        "Their postings are included.",
    );
  }

  // The last-mile pay pass the per-page call deliberately skipped.
  //
  // Switching it off per page was right; never switching it back on was not.
  // The comment there promised the survivors would be enriched by "the
  // caller's own enrichment", but a caller that renders straight from these
  // results — sweep_results into render_report, which is the common path — has
  // no such step, so every posting came back "salary not stated" however
  // plainly it stated one. It runs on the survivors only, which is what the
  // flag always meant.
  if (jobs.length) {
    // Under a clock of its own. The board loop's deadline has already passed
    // by here, and this is one request per returned job — on an exhaustive
    // sweep that is tens of thousands of them, which without a bound would run
    // for hours after the sweep itself had finished. Each lookup catches its
    // own failure, so a deadline reached mid-pass costs the pay of the jobs not
    // yet reached, never the jobs themselves.
    const remaining = input.exhaustive ? undefined : Math.max(0, started + budget - now());
    if (deps.signal?.aborted) {
      // Cancelled: no pay lookups at all, and nothing already published changes.
    } else if (remaining === 0) {
      emit(
        "The time budget ended before salary enrichment could run. Returned postings were kept, but salary may not have been checked.",
      );
    } else {
      // Copies, because the originals are the very objects a poller already holds; a change reaches it only as a revision, which a cancelled sweep refuses.
      const copies = jobs.map(enrichableCopy);
      const enrichmentTimedOut = await withAbortSignal(deps.signal, () =>
        withDeadline(remaining, async () => {
          const paying = (done: number) => progress(`checking pay on ${done} of ${copies.length} catalog candidates`);
          paying(0);
          // In slices, so a pass over thousands of jobs shows movement to whoever is polling.
          for (let at = 0; at < copies.length; at += PAY_PROGRESS_SLICE) {
            if (at) paying(at);
            await attachSalaries(copies.slice(at, at + PAY_PROGRESS_SLICE));
          }
          return currentDeadline()?.aborted === true;
        }),
      ).catch(() => true);
      if (!deps.signal?.aborted) {
        // Pay found now changes jobs a poller may already hold, so each one is announced as a revision rather than left for the final snapshot alone.
        copies.forEach((copy, i) => {
          const original = jobs[i]!;
          if (copy.salary === original.salary && copy.company === original.company) return;
          jobs[i] = copy;
          deps.onRevise?.(copy);
        });
      }
      if (enrichmentTimedOut && !deps.signal?.aborted) {
        emit(
          "The time budget ended during salary enrichment. Returned postings were kept, but salary may not have been checked for every posting.",
        );
      }
    }
  }

  const elapsed = now() - started;
  log.info("catalog sweep", {
    pages: pagesRead,
    boards: boardsRead,
    total,
    found: jobs.length,
    elapsed_ms: elapsed,
    exhausted,
  });
  const skipped = skippedSoFar();
  const unconfirmed = [...rejectedBoards.values()].filter((board) => board.reason === "unconfirmed_host").length;
  return {
    jobs,
    warnings,
    skipped,
    meta: {
      boards_read: boardsRead,
      ...(boardsFailed ? { boards_failed: boardsFailed } : {}),
      ...(unreadableBoards.size ? { boards_unreadable: unreadableBoards.size } : {}),
      ...(unconfirmed ? { boards_unconfirmed: unconfirmed } : {}),
      ...(answeredBoards.size ? { boards_answered: answeredBoards.size } : {}),
      ...(partialBoards.size ? { boards_partial: partialBoards.size } : {}),
      ...(!exhausted && stoppedBy ? { stopped_by: stoppedBy } : {}),
      slice_total: total,
      pages: pagesRead,
      exhausted,
      ...(refusedTotal ? { throttled } : {}),
      ...(recoveredTotal ? { throttle_recovered: recovered } : {}),
      elapsed_ms: elapsed,
    },
  };
}
