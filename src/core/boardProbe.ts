/**
 * Whether a board someone named is a board at all.
 *
 * People paste these by hand into Hacker News comments and Bluesky posts, so a
 * quarter of them do not resolve: `jobs.ashbyhq.com/blog` is Ashby writing
 * about itself, and plenty of companies have since closed their board. A board
 * that answers nothing looks like coverage and then costs a request on every
 * sweep for ever, which is worse than never having heard of it.
 *
 * Shared between the discovery sources so they cannot disagree about what
 * counts as real. They did disagree: Hacker News probed and Bluesky recorded
 * whatever it parsed, so the same bad token was rejected from one source and
 * learned from the other.
 */
import { expandBoards, type BoardRef } from "./expandBoards.js";

/** Reads one posting per candidate to see whether the board answers. */
export async function probeBoards(boards: BoardRef[]): Promise<BoardRef[]> {
  if (!boards.length) return [];
  const result = await expandBoards({
    boards,
    // Everything, because the question is whether the board answers rather
    // than whether it is hiring today.
    freshness_hours: 24 * 365 * 5,
    include_undated: true,
    defer_salary: true,
    limit: 1,
  });
  const live = new Set(result.meta.boards.filter((b) => b.reachable).map((b) => `${b.source}:${b.token}`));
  return boards.filter((b) => live.has(`${b.source}:${b.token}`));
}
