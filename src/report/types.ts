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

export interface ReportOptions {
  /** Shown as the page heading, e.g. the roles searched for. */
  title?: string;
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
  /** Overrides "now" for deterministic output in tests. */
  now?: number;
}

export interface ReportInput extends ReportOptions {
  jobs: Job[];
  warnings?: string[];
}
