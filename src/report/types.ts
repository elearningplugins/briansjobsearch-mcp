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
  | "1" | "4" | "8" | "12" | "24" | "48" | "72" | "168" | "720" | "all"
  /** The site's "older than" ranges, which select stale postings rather than fresh. */
  | "older1month" | "older3months" | "older6months";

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
   * Send an anonymous pageview to Simple Analytics, as the site does.
   * On by default; pass false to leave it out. No cookies, no identifiers,
   * and the search terms are kept out of the recorded URL.
   */
  analytics?: boolean;
  /**
   * Hostname the beacon reports under. A report is opened from disk, where
   * there is no hostname to infer, so one has to be stated. Using a distinct
   * subdomain keeps report opens separate from visits to the site itself.
   */
  analyticsHostname?: string;
  /** Overrides "now" for deterministic output in tests. */
  now?: number;
}

export interface ReportInput extends ReportOptions {
  jobs: Job[];
}
