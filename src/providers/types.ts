import type { DiscoveryQuery } from "../core/queries.js";
import type { RawHit } from "../core/types.js";

export interface SearchProvider {
  readonly name: string;
  /**
   * How many queries the pipeline may run against this provider at once.
   * Key-free engines block on parallel traffic; a paid API does not care.
   */
  readonly concurrency?: number;
  /** Minimum gap between consecutive queries, in milliseconds. */
  readonly minIntervalMs?: number;
  /** Resolves to whatever hits it got. Throws only on unrecoverable failure. */
  search(query: DiscoveryQuery): Promise<RawHit[]>;
  /** Releases anything long-lived, such as a browser connection. */
  close?(): void;
  /**
   * Returns and clears anything the user should be told about this run — a
   * CAPTCHA that needed solving, a challenge that went unanswered.
   */
  drainNotices?(): string[];
}
