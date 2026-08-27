import { boardFromUrl, expandBoards } from "./expandBoards.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { SOURCES } from "./sources.js";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";

/**
 * Job boards named in Hacker News comments.
 *
 * The monthly "Who is hiring?" threads are twenty years of people posting where
 * to apply, and the Algolia index over them is public, keyless and dated. It is
 * the richest board source found so far by a wide margin: fifteen requests
 * returned 1,228 comments carrying 525 distinct boards, 230 of which this
 * catalog did not have.
 *
 * The search is for the *link*, not the words. Searching "hiring" finds
 * opinions about hiring; searching "ashbyhq.com" finds boards.
 *
 * What makes it different from the other sources is that people type these by
 * hand, so a quarter of them do not resolve — `jobs.ashbyhq.com/blog` is Ashby
 * writing about itself, and plenty of companies have since closed their board.
 * Nothing is written down until it has answered: a board that answers nothing
 * looks like coverage and costs a request on every sweep for ever.
 */

const ALGOLIA = "https://hn.algolia.com/api/v1/search_by_date";

/** One query per platform domain, taken from the source registry. */
export const ATS_QUERIES = [...new Set(SOURCES.flatMap((s) => s.domains.map((d) => d.split("/")[0]!)))]
  .filter((domain) => domain.includes(".") && !domain.startsWith("www."))
  .sort();

/** HN escapes slashes and wraps links in markup; a URL is not one until that is undone. */
export function unescapeComment(text: string | null | undefined): string {
  if (typeof text !== "string") return "";
  return text
    .replace(/&#x2F;/g, "/")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]*>/g, " ");
}

interface Comment {
  comment_text?: string | null;
  created_at?: string;
}

/** Every board named by a link in these comments, in the order seen. */
export function boardsInComments(comments: Comment[] | null | undefined): BoardRef[] {
  const out: BoardRef[] = [];
  const seen = new Set<string>();
  for (const comment of Array.isArray(comments) ? comments : []) {
    const text = unescapeComment(comment?.comment_text);
    for (const match of text.matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) {
      // The same reader a search hit goes through, so a platform's own pages
      // name no board here either.
      const ref = boardFromUrl(match[0].replace(/[.,;:]+$/, ""));
      if (!ref) continue;
      const key = `${ref.source}:${ref.token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

export interface HackerNewsInput {
  queries?: string[];
  /** Comments fetched per query. Algolia allows a thousand. */
  perQuery?: number;
  fetch?: (query: string) => Promise<Comment[]>;
  /**
   * Which candidates actually answer. Null skips the check, and then nothing
   * is written down — an unverified board may be returned but is never learned.
   */
  validate?: ((boards: BoardRef[]) => Promise<BoardRef[]>) | null;
  record?: (boards: Array<{ source: string; token: string; name: string }>) => void;
}

export interface HackerNewsResult {
  boards: BoardRef[];
  warnings: string[];
  meta: { queries: number; comments: number; candidates: number; rejected: number; elapsed_ms: number };
}

/** Reads one board per candidate to see whether it is a board at all. */
async function probeBoards(boards: BoardRef[]): Promise<BoardRef[]> {
  if (!boards.length) return [];
  const result = await expandBoards({
    boards,
    // Everything, because the question is whether the board answers rather
    // than whether it is hiring today.
    freshness_hours: 24 * 365 * 5,
    include_undated: true,
    include_salary: false,
    limit: 1,
  });
  const live = new Set(result.meta.boards.filter((b) => b.reachable).map((b) => `${b.source}:${b.token}`));
  return boards.filter((b) => live.has(`${b.source}:${b.token}`));
}

export async function discoverHackerNewsBoards(input: HackerNewsInput = {}): Promise<HackerNewsResult> {
  const started = Date.now();
  const queries = input.queries?.length ? input.queries : ATS_QUERIES;
  const perQuery = Math.min(1000, Math.max(1, input.perQuery ?? 100));
  const validate = input.validate === null ? null : (input.validate ?? probeBoards);
  const record = input.record ?? ((boards) => recordLearnedBoards(boards));

  const fetchComments =
    input.fetch ??
    (async (query: string) => {
      const url = `${ALGOLIA}?query=${encodeURIComponent(query)}&tags=comment&hitsPerPage=${perQuery}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return ((await response.json()) as { hits?: Comment[] }).hits ?? [];
    });

  const candidates = new Map<string, BoardRef>();
  const warnings: string[] = [];
  let comments = 0;

  for (const query of queries) {
    try {
      const hits = await fetchComments(query);
      comments += hits.length;
      for (const ref of boardsInComments(hits)) candidates.set(`${ref.source}:${ref.token}`, ref);
    } catch (error) {
      // One platform's query failing says nothing about the rest.
      warnings.push(`Hacker News query "${query}" failed: ${String(error)}`);
    }
  }

  const found = [...candidates.values()];
  const boards = validate ? await validate(found) : found;
  const rejected = found.length - boards.length;
  if (rejected > 0) {
    warnings.push(
      `${rejected} of ${found.length} board(s) named in comments did not answer and were not kept — ` +
        "people paste these by hand, and companies close boards.",
    );
  }
  // Only what answered, and only when it was checked.
  if (validate && boards.length) record(boards.map((b) => ({ ...b, name: "" })));

  const elapsed = Date.now() - started;
  log.info("hacker news discovery", { queries: queries.length, comments, candidates: found.length, kept: boards.length });
  return { boards, warnings, meta: { queries: queries.length, comments, candidates: found.length, rejected, elapsed_ms: elapsed } };
}
