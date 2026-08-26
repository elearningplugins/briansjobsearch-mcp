import { catalogBoards, loadCatalog } from "./catalog.js";
import { expandBoards } from "./expandBoards.js";
import { widenRoles } from "./roleSynonyms.js";
import { log } from "../log.js";
import type { CatalogRow } from "./catalog.js";
import type { Job } from "./types.js";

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
  country?: string;
  industry?: string;
  freshness_hours?: number;
  exclude?: string[];
  remote?: boolean;
  limit?: number;
  budget_ms?: number;
  /** Match adjacent titles too. Default false here: a sweep is expensive and
   * a widened role multiplies what counts as a match. */
  widen_roles?: boolean;
}

/** Injected so the budget loop can be tested without a network or a clock. */
export interface CatalogSweepDeps {
  expand?: (input: {
    boards: Array<{ source: string; token: string }>;
    roles: string[];
  }) => Promise<{ jobs: Job[]; warnings: string[] }>;
  now?: () => number;
  /** Called as each job is found, so a long sweep can be watched. */
  onJob?: (job: Job) => void;
  /** Called after each page, for progress. */
  onProgress?: (progress: { boards_read: number; slice_total: number; jobs: number }) => void;
}

export interface CatalogSweepResult {
  jobs: Job[];
  warnings: string[];
  meta: {
    boards_read: number;
    slice_total: number;
    pages: number;
    /** True only when the whole filtered slice was read. */
    exhausted: boolean;
    elapsed_ms: number;
  };
}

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
    // The guard exists to stop a caller paging a whole platform by accident.
    // This is not an accident: it is bounded by a clock and a job count.
    allow_unfiltered: true,
  };

  const expand =
    deps.expand ??
    (async ({ boards, roles }) => {
      const result = await expandBoards({
        boards: boards as Array<{ source: never; token: string }>,
        max_age_ms: input.max_age_ms ?? 30 * 60_000,
        // Raw, not widened. expand_boards widens for itself, and widening twice
        // is not idempotent — a second pass turns "QA Engineer" into "Software
        // Engineer" and the sweep comes back full of SRE and platform roles.
        roles,
        freshness_hours: input.freshness_hours,
        exclude: input.exclude,
        remote: input.remote,
        limit: Math.max(wanted * 2, CATALOG_SWEEP_PAGE),
        // Pay costs one request per surviving job, and a sweep's currency is
        // requests. The postings it finds still go through the caller's own
        // enrichment, which reads the page anyway.
        include_salary: false,
      });
      return { jobs: result.jobs, warnings: result.warnings };
    });

  // Widening is off by default here, unlike expand_boards: a sweep already
  // costs thousands of requests, and a widened role multiplies what counts as
  // a match rather than what is fetched.
  const sweepRoles = input.widen_roles ? widenRoles(input.roles) : input.roles;

  const jobs: Job[] = [];
  const warnings: string[] = [];
  let pages = 0;
  let boardsRead = 0;
  let exhausted = false;
  let stop = false;

  // The whole slice up front, so several pages can be read at once and no board
  // is handed to two workers.
  const slice = catalogBoards({ ...filter, limit: CATALOG_SWEEP_PAGE, offset: 0 }, catalog);
  const total = slice.total;
  const pageStarts: number[] = [];
  for (let at = Math.max(0, input.start_offset ?? 0); at < total; at += CATALOG_SWEEP_PAGE) pageStarts.push(at);

  let nextPage = 0;
  const worker = async () => {
    for (;;) {
      if (stop) return;
      const index = nextPage++;
      if (index >= pageStarts.length) return;
      const offset = pageStarts[index]!;
      const page = catalogBoards({ ...filter, offset }, catalog);
      if (!page.boards.length) return;

      try {
        const result = await expand({ boards: page.boards, roles: sweepRoles });
        for (const job of result.jobs) {
          jobs.push(job);
          deps.onJob?.(job);
        }
        warnings.push(...result.warnings);
      } catch (error) {
        // One bad page is not a reason to abandon the pages behind it.
        warnings.push(`Catalog page at offset ${offset} could not be expanded: ${String(error)}`);
      }
      pages++;
      boardsRead += page.boards.length;
      deps.onProgress?.({ boards_read: boardsRead, slice_total: total, jobs: jobs.length });

      if (input.exhaustive) continue;
      // A budgeted sweep is a sample: it stops when it has enough, or when the
      // clock says the caller's deadline is closer than the next page.
      if (jobs.length >= wanted || now() - started >= budget) {
        stop = true;
        return;
      }
    }
  };

  const workers = Math.max(1, Math.min(input.concurrency ?? 1, 16));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (!stop && boardsRead >= total - (input.start_offset ?? 0)) exhausted = true;

  if (!pages) {
    warnings.push(
      "The board catalog holds nothing matching that filter, so this run depends entirely on search. " +
        "The catalog is a partial list of employers; that is not evidence nobody is hiring.",
    );
  } else if (!exhausted) {
    warnings.push(
      `Read ${boardsRead} of ${total} catalogued board(s) before the budget ran out. ` +
        "The rest were not looked at — this is a sample of the catalog, not a search of it.",
    );
  }

  const elapsed = now() - started;
  log.info("catalog sweep", { pages, boards: boardsRead, total, found: jobs.length, elapsed_ms: elapsed, exhausted });
  return { jobs, warnings, meta: { boards_read: boardsRead, slice_total: total, pages, exhausted, elapsed_ms: elapsed } };
}
