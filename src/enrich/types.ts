import type { FreshnessConfidence } from "../core/types.js";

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
  remote?: boolean;
  /** Set when the enricher positively determined the posting is closed. */
  closed?: boolean;
}
