import { boardFromUrl } from "./expandBoards.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { httpFetch } from "./http.js";
import { probeBoards } from "./boardProbe.js";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";

/** Job boards named on Bluesky. */

const HOST = "https://public.api.bsky.app/xrpc";

/** Feeds worth reading, chosen by reading them rather than by name. */
export const DEFAULT_JOB_FEEDS = [
  // Games: the busiest of them, and almost entirely genuine hiring posts.
  "at://did:plc:4jrld6fwpnwqehtce56qshzv/app.bsky.feed.generator/game-jobs",
  // A curated board, mixed industries.
  "at://did:plc:cynm7xc22puvtpszxsefc52s/app.bsky.feed.generator/BlackSkyJobs",
  // Research and pharma, where the large Workday tenants turn up.
  "at://did:plc:l2avu4v54ve3civsgov4a7w7/app.bsky.feed.generator/aaan6kxmgajiy",
  "at://did:plc:odqmsar3ikz5ubokya4sempk/app.bsky.feed.generator/aaahu6g4bonog",
  "at://did:plc:cusj5ldze72ezfyhc5hnkd44/app.bsky.feed.generator/aaad3idyufe2g",
];

/** Pages read per feed. A hundred posts a page, and older posts are staler pointers. */
const MAX_FEED_PAGES = 5;

export function feedUrl(feed: string, cursor: string | null): string {
  const url = new URL(`${HOST}/app.bsky.feed.getFeed`);
  url.searchParams.set("feed", feed);
  url.searchParams.set("limit", "100");
  if (cursor) url.searchParams.set("cursor", cursor);
  return url.toString();
}

interface FeedPage {
  feed?: Array<{
    post?: { record?: { text?: string; facets?: Array<{ features?: Array<{ uri?: string }> }> } };
  }> | null;
  cursor?: string;
}

/** Every board a page of posts links to, deduplicated, in the order seen. */
export function boardsInFeed(page: FeedPage): BoardRef[] {
  const out: BoardRef[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(page?.feed) ? page.feed : []) {
    const record = item?.post?.record;
    if (!record) continue;
    const links = (record.facets ?? []).flatMap((facet) => (facet?.features ?? []).map((f) => f?.uri).filter(Boolean));
    for (const link of links as string[]) {
      // The same reader a search hit goes through, so a link to a platform's marketing site names no board here either.
      const ref = boardFromUrl(link);
      if (!ref) continue;
      const key = `${ref.source}:${ref.token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

export interface BlueskyDiscoveryInput {
  feeds?: string[];
  maxPages?: number;
  fetch?: (url: string) => Promise<FeedPage>;
  /** Which candidates actually answer. */
  validate?: ((boards: BoardRef[]) => Promise<BoardRef[]>) | null;
  record?: (boards: Array<{ source: string; token: string; name: string }>) => void;
}

export interface BlueskyDiscoveryResult {
  boards: BoardRef[];
  warnings: string[];
  meta: {
    feeds: number;
    requests: number;
    /** Feeds that answered at least one page; zero means nothing was read. */
    succeeded: number;
    posts: number;
    candidates: number;
    rejected: number;
    elapsed_ms: number;
  };
}

/** Reads the jobs feeds and returns the boards they point at. */
export async function discoverBlueskyBoards(input: BlueskyDiscoveryInput = {}): Promise<BlueskyDiscoveryResult> {
  const started = Date.now();
  const feeds = input.feeds?.length ? input.feeds : DEFAULT_JOB_FEEDS;
  const maxPages = Math.max(1, input.maxPages ?? MAX_FEED_PAGES);
  const fetchPage =
    input.fetch ??
    (async (url: string) => {
      const response = await httpFetch(url, { timeoutMs: 25_000, retries: 0 });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as FeedPage;
    });
  const record = input.record ?? ((boards) => recordLearnedBoards(boards));

  const boards: BoardRef[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];
  let requests = 0;
  let posts = 0;
  let succeeded = 0;

  for (const feed of feeds) {
    let cursor: string | null = null;
    let read = 0;
    for (let page = 0; page < maxPages; page++) {
      let payload: FeedPage;
      try {
        // Counted before the await: a request that throws still cost one, and counting after undercounted exactly the runs worth knowing about.
        requests++;
        payload = await fetchPage(feedUrl(feed, cursor));
        read++;
      } catch (error) {
        // One feed being unreadable says nothing about the others.
        warnings.push(`Feed ${feed.split("/").pop()} could not be read: ${String(error)}`);
        break;
      }
      posts += Array.isArray(payload?.feed) ? payload.feed.length : 0;
      for (const ref of boardsInFeed(payload)) {
        const key = `${ref.source}:${ref.token}`;
        if (seen.has(key)) continue;
        seen.add(key);
        boards.push(ref);
      }
      cursor = payload?.cursor ?? null;
      if (!cursor) break;
    }
    if (read > 0) succeeded++;
  }

  const validate = input.validate === null ? null : (input.validate ?? probeBoards);
  const kept = validate ? await validate(boards) : boards;
  const rejected = boards.length - kept.length;
  if (rejected > 0) {
    warnings.push(
      `${rejected} of ${boards.length} board(s) named in posts did not answer and were not kept — ` +
        "people paste these by hand, and companies close boards.",
    );
  }

  // A board named once is one this tool can read directly for ever after, which is worth more than the post that named it.
  if (validate && kept.length) record(kept.map((b) => ({ ...b, name: "" })));

  const elapsed = Date.now() - started;
  log.info("bluesky discovery", {
    feeds: feeds.length,
    requests,
    posts,
    candidates: boards.length,
    boards: kept.length,
    elapsed_ms: elapsed,
  });
  return {
    boards: kept,
    warnings,
    meta: { feeds: feeds.length, requests, succeeded, posts, candidates: boards.length, rejected, elapsed_ms: elapsed },
  };
}
