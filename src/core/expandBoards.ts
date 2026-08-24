import { dedupe } from "./dedupe.js";
import { httpFetch, mapLimit } from "./http.js";
import { jobId } from "./normalize.js";
import { log } from "../log.js";
import type { Job } from "./types.js";

/** The ATS platforms that publish a whole board in one request. */
export type BoardSource = "greenhouse" | "lever" | "ashby";

export interface BoardRef {
  source: BoardSource;
  /** The board/company token, e.g. "gympass". */
  token: string;
}

export interface ExpandBoardsInput {
  /** Search-result URLs to take board tokens from. */
  urls?: string[];
  /** Boards to pull directly, when you already know them. */
  boards?: BoardRef[];
  freshness_hours?: number;
  /** Keep only postings whose title matches one of these terms. */
  roles?: string[];
  exclude?: string[];
  remote?: boolean;
  limit?: number;
}

export interface ExpandBoardsResult {
  jobs: Job[];
  warnings: string[];
  meta: {
    boards: Array<{ source: BoardSource; token: string; postings: number; fresh: number }>;
    boards_expanded: number;
    postings_seen: number;
    fresh: number;
    returned: number;
    elapsed_ms: number;
  };
}

/**
 * Pulls the board token out of a posting URL.
 *
 * A stale search result is still a perfectly good pointer to a company, which
 * is the whole point of this: search is bad at ranking new postings but fine at
 * telling you who is hiring on which ATS.
 */
export function boardFromUrl(url: string): BoardRef | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  const token = segments[0];
  if (!token) return null;

  if (host.endsWith("greenhouse.io")) {
    // Embedded boards put the token in the query string instead.
    if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
      return { source: "greenhouse", token };
    }
    return null;
  }
  if (host.endsWith("lever.co")) return { source: "lever", token };
  if (host.endsWith("ashbyhq.com")) return { source: "ashby", token };
  return null;
}

interface RawPosting {
  title: string;
  company: string;
  location: string;
  posted_at: string | null;
  apply_url: string;
  snippet: string;
  remote?: boolean;
}

/** Greenhouse publishes `first_published` right in the board listing. */
async function fetchGreenhouse(token: string): Promise<RawPosting[]> {
  const response = await httpFetch(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`,
    { timeoutMs: 20_000, retries: 1 },
  );
  if (!response.ok) return [];
  const body = (await response.json()) as {
    jobs?: Array<{
      title?: string; company_name?: string; absolute_url?: string;
      location?: { name?: string }; first_published?: string; updated_at?: string;
    }>;
  };
  return (body.jobs ?? []).map((job) => ({
    title: job.title ?? "",
    company: job.company_name ?? token.replace(/[-_]/g, " "),
    location: job.location?.name ?? "",
    posted_at: job.first_published ?? job.updated_at ?? null,
    apply_url: job.absolute_url ?? "",
    snippet: "",
  }));
}

async function fetchLever(token: string): Promise<RawPosting[]> {
  const response = await httpFetch(
    `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`,
    { timeoutMs: 20_000, retries: 1 },
  );
  if (!response.ok) return [];
  const body = (await response.json()) as Array<{
    text?: string; createdAt?: number; hostedUrl?: string; applyUrl?: string;
    descriptionPlain?: string; workplaceType?: string;
    categories?: { location?: string };
  }>;
  if (!Array.isArray(body)) return [];
  return body.map((posting) => ({
    title: posting.text ?? "",
    company: token.replace(/[-_]/g, " "),
    location: posting.categories?.location ?? "",
    posted_at: posting.createdAt ? new Date(posting.createdAt).toISOString() : null,
    apply_url: posting.hostedUrl ?? posting.applyUrl ?? "",
    snippet: (posting.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    remote: /remote/i.test(`${posting.workplaceType ?? ""} ${posting.categories?.location ?? ""}`),
  }));
}

async function fetchAshby(token: string): Promise<RawPosting[]> {
  const response = await httpFetch(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`,
    { timeoutMs: 20_000, retries: 1 },
  );
  if (!response.ok) return [];
  const body = (await response.json()) as {
    jobs?: Array<{
      title?: string; location?: string; publishedAt?: string; isListed?: boolean;
      isRemote?: boolean; jobUrl?: string; applyUrl?: string; descriptionPlain?: string;
    }>;
  };
  return (body.jobs ?? [])
    // A board only lists what is open, so isListed:false is already closed.
    .filter((job) => job.isListed !== false)
    .map((job) => ({
      title: (job.title ?? "").trim(),
      company: token.replace(/[-_]/g, " "),
      location: job.location ?? "",
      posted_at: job.publishedAt ?? null,
      apply_url: job.jobUrl ?? job.applyUrl ?? "",
      snippet: (job.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      remote: Boolean(job.isRemote),
    }));
}

const FETCHERS: Record<BoardSource, (token: string) => Promise<RawPosting[]>> = {
  greenhouse: fetchGreenhouse,
  lever: fetchLever,
  ashby: fetchAshby,
};

/** Loose title match: every word of some role term appears in the title. */
export function titleMatches(title: string, roles: string[]): boolean {
  if (!roles.length) return true;
  const haystack = title.toLowerCase();
  return roles.some((role) =>
    role
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((word) => haystack.includes(word)),
  );
}

/**
 * Expands search hits into whole ATS boards, and keeps what is genuinely new.
 *
 * Search engines rank by relevance, which correlates with age, so a brand-new
 * posting rarely surfaces — but the *company* does. Greenhouse, Lever and Ashby
 * each publish their full board in a single request, with an authoritative
 * publish timestamp per posting. So one stale hit is enough to find everything
 * that company posted today, including jobs no search would ever return.
 *
 * Stateless by construction: board tokens are rediscovered from the search
 * results each run, never stored.
 */
export async function expandBoards(input: ExpandBoardsInput): Promise<ExpandBoardsResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const freshnessHours = input.freshness_hours ?? 24;
  const limit = Math.max(1, input.limit ?? 50);
  const cutoff = Date.now() - freshnessHours * 3600_000;

  // Dedupe boards: many search hits point at the same company.
  const byKey = new Map<string, BoardRef>();
  for (const ref of input.boards ?? []) byKey.set(`${ref.source}:${ref.token}`, ref);
  for (const url of input.urls ?? []) {
    const ref = boardFromUrl(url);
    if (ref) byKey.set(`${ref.source}:${ref.token}`, ref);
  }
  const boards = [...byKey.values()];

  if (!boards.length) {
    return empty(
      warnings.concat(
        "No Greenhouse, Lever or Ashby boards could be identified from those URLs. " +
          "Only those three publish a whole board in one request; other ATS platforms " +
          "have to be verified posting by posting with verify_jobs.",
      ),
      started,
    );
  }

  const perBoard = await mapLimit(boards, 4, async (board) => {
    try {
      const postings = await FETCHERS[board.source](board.token);
      return { board, postings };
    } catch (error) {
      log.debug("board fetch failed", { ...board, error: String(error) });
      return { board, postings: [] as RawPosting[] };
    }
  });

  const roles = (input.roles ?? []).filter((r) => r.trim());
  const excludes = (input.exclude ?? []).filter((e) => e.trim());
  const jobs: Job[] = [];
  const boardStats: ExpandBoardsResult["meta"]["boards"] = [];
  let seen = 0;

  for (const { board, postings } of perBoard) {
    seen += postings.length;
    let fresh = 0;

    for (const posting of postings) {
      if (!posting.apply_url || !posting.title) continue;
      const stamp = posting.posted_at ? Date.parse(posting.posted_at) : Number.NaN;
      // No timestamp means we cannot claim it is new, so it does not belong here.
      if (Number.isNaN(stamp) || stamp < cutoff) continue;
      fresh++;

      if (!titleMatches(posting.title, roles)) continue;
      const haystack = `${posting.title} ${posting.company} ${posting.snippet}`.toLowerCase();
      if (excludes.some((term) => haystack.includes(term.toLowerCase()))) continue;
      const remote = posting.remote ?? /remote/i.test(`${posting.location} ${posting.title}`);
      if (input.remote === false && remote) continue;

      jobs.push({
        id: jobId(posting.apply_url),
        title: posting.title,
        company: posting.company,
        location: posting.location,
        remote,
        posted_at: new Date(stamp).toISOString(),
        // Straight from the ATS, which is the most trustworthy source there is.
        freshness_confidence: "high",
        source: board.source,
        apply_url: posting.apply_url,
        snippet: posting.snippet,
      });
    }
    boardStats.push({ ...board, postings: postings.length, fresh });
  }

  const empties = boardStats.filter((b) => b.postings === 0);
  if (empties.length) {
    warnings.push(`${empties.length} board(s) returned nothing: ${empties.map((b) => b.token).join(", ")}.`);
  }

  // A board commonly carries one role several times, once per location, each
  // with its own posting id — so URL equality is not enough to collapse them.
  const unique = dedupe(jobs);
  const collapsed = jobs.length - unique.length;
  if (collapsed > 0) {
    warnings.push(`Collapsed ${collapsed} duplicate posting(s) of the same role.`);
  }

  unique.sort((a, b) => Date.parse(b.posted_at ?? "") - Date.parse(a.posted_at ?? ""));
  const returned = unique.slice(0, limit);
  log.info("expanded boards", { boards: boards.length, seen, fresh: jobs.length });

  if (!returned.length) {
    warnings.push(
      `None of the ${seen} postings on those ${boards.length} board(s) were published in the last ${freshnessHours}h.`,
    );
  }

  return {
    jobs: returned,
    warnings,
    meta: {
      boards: boardStats,
      boards_expanded: boards.length,
      postings_seen: seen,
      fresh: unique.length,
      returned: returned.length,
      elapsed_ms: Date.now() - started,
    },
  };
}

function empty(warnings: string[], started: number): ExpandBoardsResult {
  return {
    jobs: [],
    warnings,
    meta: {
      boards: [], boards_expanded: 0, postings_seen: 0, fresh: 0, returned: 0,
      elapsed_ms: Date.now() - started,
    },
  };
}
