/** How many results a caller's limit allows: 0 means no limit, as every tool that takes one advertises, and an omitted limit takes the tool's default. */
export function resultLimit(limit: number | undefined, fallback: number): number {
  const asked = limit ?? fallback;
  return asked <= 0 ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(asked));
}
