/** Boards that answered out of the slice: a refused or broken board was tried but not read, so it is counted apart rather than as read. */
export function boardsSummary(meta: {
  boards_read: number;
  slice_total: number;
  throttled?: Record<string, number>;
  boards_failed?: number;
  boards_unreadable?: number;
}): string {
  const refused = Object.values(meta.throttled ?? {}).reduce((sum, count) => sum + count, 0);
  const unread = Math.min(meta.boards_read, refused + (meta.boards_failed ?? 0) + (meta.boards_unreadable ?? 0));
  const read = `read ${meta.boards_read - unread} of ${meta.slice_total} board(s)`;
  return unread ? `${read} (${unread} more refused or unreadable; see the warnings)` : read;
}
