/** A feed's date as an ISO timestamp, or null when it states none or states one no calendar holds, so one bad value never throws away a board. */
export function isoDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (value === "" || value === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A posting's date fields from what its feed states, marking a stated date that could not be read and a day stated with no time, which no reader may treat as a timestamp. */
export function postedDate(value: unknown): {
  posted_at: string | null;
  date_invalid?: true;
  dayResolutionOnly?: true;
} {
  const posted_at = isoDate(value);
  if (value && !posted_at) return { posted_at, date_invalid: true };
  return posted_at && isDayOnly(value) ? { posted_at, dayResolutionOnly: true } : { posted_at };
}

/** Whether a date states a day and no time of day, which supports an age in days and nothing finer. */
export function isDayOnly(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}
