import type { Job } from "../core/types.js";

/** One rotating sponsor slot, in the shape briansjobsearch.com uses. */
export interface Sponsor {
  campaign: string;
  /** Relative likelihood of being shown. */
  weight?: number;
  copy: string;
  linktext: string;
  url: string;
}

/** The windows the site offers, and the labels it gives them. */
export type ReportWindow =
  | "1"
  | "4"
  | "8"
  | "12"
  | "24"
  | "48"
  | "72"
  | "168"
  | "720"
  | "all"
  /** The site's "older than" ranges, which select stale postings rather than fresh. */
  | "older1month"
  | "older3months"
  | "older6months";

export interface ReportOptions {
  /**
   * The theme of the search, as a person would say it — "QA", "Product
   * Manager". It heads the results next to the selected time filter, the way
   * the site titles each group.
   */
  title?: string;
  /** Which window is selected on load. Default "24". */
  window?: ReportWindow;
  /** The search that produced this, echoed back for context. */
  query?: string;
  /** Sponsors to rotate between. One is chosen per page load, by weight. */
  sponsors?: Sponsor[];
  /**
   * Says on the page that this was built from an unfinished sweep, and from how
   * much of it. A partial report is otherwise indistinguishable from a complete
   * one — same layout, same confident list — and the reader has no way to know
   * that most of the catalog went unread.
   */
  coverage_note?: string;
  /** Overrides "now" for deterministic output in tests. */
  now?: number;
}

export interface ReportInput extends ReportOptions {
  jobs: Job[];
}
