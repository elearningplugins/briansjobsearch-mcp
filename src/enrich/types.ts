import type { FreshnessConfidence, Workplace } from "../core/types.js";

/** What an enricher can establish about a posting. */
export interface EnrichedFields {
  title: string;
  company: string;
  location: string;
  posted_at: string | null;
  freshness_confidence: FreshnessConfidence;
  apply_url: string;
  snippet: string;
  source: string;
  /**
   * Pay as the posting states it, read from the whole page rather than the
   * snippet. Undefined means the enricher did not look; null means it looked
   * and the posting states none.
   */
  salary?: string | null;
  remote?: boolean;
  workplace?: Workplace | null;
  /** True when the platform's own record of the posting was read just now, which shows it is open where a script-drawn page cannot. */
  listed?: boolean;
  /**
   * Set when the enricher positively determined the posting is closed, naming
   * the evidence that said so.
   *
   * This was a boolean, and that collapsed four unrelated verdicts into one
   * word. A posting whose host answers 404 is gone; one whose page says the
   * role is filled is closed on the employer's word; one whose `validThrough`
   * has elapsed may simply have an expiry nobody updated, which is common and
   * routinely outlives a live posting. Telling a caller only "the posting is
   * closed" gives them no way to judge which they are looking at, and the
   * question being asked of this tool is almost always "why is this job not in
   * my list?".
   */
  closed?: ClosedReason;
  /** Supporting detail for `closed` — the stated expiry date, and so on. */
  closedDetail?: string;
}

/** Why a posting was judged closed. Ordered from most to least conclusive. */
export type ClosedReason =
  /** The host answered 404 or 410, or the board no longer carries it. */
  | "gone"
  /** The platform's own API marks it unlisted. */
  | "delisted"
  /** The page text says the role is filled or no longer accepting. */
  | "stated-filled"
  /** The posting's schema.org `validThrough` is in the past. */
  | "expired";
