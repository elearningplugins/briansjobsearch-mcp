/** Whether a board someone named is a board at all. */
import { expandBoards, type BoardRef } from "./expandBoards.js";

/** Reads one posting per candidate to see whether the board answers. */
export async function probeBoards(boards: BoardRef[]): Promise<BoardRef[]> {
  if (!boards.length) return [];
  const result = await expandBoards({
    boards,
    // Everything, because the question is whether the board answers rather than whether it is hiring today.
    freshness_hours: 24 * 365 * 5,
    include_undated: true,
    defer_salary: true,
    limit: 1,
  });
  // SmartRecruiters answers any company name with an empty list, so only a posting proves one of its boards is real.
  const live = new Set(
    result.meta.boards
      .filter((b) => b.reachable && (b.source !== "smartrecruiters" || b.postings > 0))
      .map((b) => `${b.source}:${b.token}`),
  );
  return boards.filter((b) => live.has(`${b.source}:${b.token}`));
}
