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
   * Off by default: a file on someone's disk quietly calling home is a
   * different proposition from a website doing it, so it has to be asked for.
   */
  analytics?: boolean;
  /** Overrides "now" for deterministic output in tests. */
  now?: number;
}

export interface ReportInput extends ReportOptions {
  jobs: Job[];
  warnings?: string[];
}
