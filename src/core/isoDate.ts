/** A feed's date as an ISO timestamp, or null when it states none or states one no calendar holds, so one bad value never throws away a board. */
export function isoDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (value === "" || value === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A posting's date fields from what its feed states, marking a stated date that could not be read. */
export function postedDate(value: unknown): { posted_at: string | null; date_invalid?: true } {
  const posted_at = isoDate(value);
  return value && !posted_at ? { posted_at, date_invalid: true } : { posted_at };
}
