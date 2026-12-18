import { boardFromUrl } from "./expandBoards.js";
import { probeBoards } from "./boardProbe.js";
import { httpFetch } from "./http.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { SOURCES } from "./sources.js";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";

/** Job boards named in Hacker News comments. */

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
      // The same reader a search hit goes through, so a platform's own pages name no board here either.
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
  /** Which candidates actually answer. */
  validate?: ((boards: BoardRef[]) => Promise<BoardRef[]>) | null;
  record?: (boards: Array<{ source: string; token: string; name: string }>) => void;
}

export interface HackerNewsResult {
  boards: BoardRef[];
  warnings: string[];
  meta: {
    queries: number;
    /** Queries that actually answered; zero means the source was not read at all. */
    succeeded: number;
    comments: number;
    candidates: number;
    rejected: number;
    elapsed_ms: number;
  };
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
      const response = await httpFetch(url, { timeoutMs: 25_000, retries: 0 });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return ((await response.json()) as { hits?: Comment[] }).hits ?? [];
    });

  const candidates = new Map<string, BoardRef>();
  const warnings: string[] = [];
  let comments = 0;
  let succeeded = 0;

  for (const query of queries) {
    try {
      const hits = await fetchComments(query);
      succeeded++;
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
  log.info("hacker news discovery", {
    queries: queries.length,
    comments,
    candidates: found.length,
    kept: boards.length,
  });
  return {
    boards,
    warnings,
    meta: { queries: queries.length, succeeded, comments, candidates: found.length, rejected, elapsed_ms: elapsed },
  };
}
