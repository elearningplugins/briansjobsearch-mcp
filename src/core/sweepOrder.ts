import type { BoardRef } from "./expandBoards.js";

/**
 * The order a sweep reads the catalog in.
 *
 * A sweep is a permutation and never a filter. Every board in the slice is
 * still read, exactly once, and a board this ordering knows nothing about is
 * read immediately after the ones it does — because a board never seen to
 * carry a QA role is exactly where an unseen QA role would be. All this buys
 * is finding some of them sooner, which is the whole of the complaint it
 * answers: a run that reads for two hours before its first result looks broken,
 * whatever it eventually returns.
 *
 * Three signals, in decreasing order of how much they are worth:
 *
 *   1. **Family memory** — this board has actually carried this kind of role.
 *      Observed, per board, and the only one of the three that is evidence
 *      rather than correlation.
 *   2. **Industry** — the catalog says this board belongs to an industry the
 *      family concentrates in. Cheap, static, and already shipped; see
 *      roleIndustries.ts for why only concentrated families get one.
 *   3. **Source rank** — platforms whose boards have carried this family more
 *      often, per board catalogued, are read before platforms that have not.
 *      Derived from the same memory as (1); see `sourceRankFromMemory`.
 *
 * Ties fall back to catalog order at every level, so a sweep stays reproducible
 * and `start_offset` still means what it said last time.
 */

/** Anything with a board identity and, where the catalog knew one, an industry. */
export interface OrderableRow {
  source: string;
  token: string;
  industry?: string;
}

export interface SweepOrderSignals {
  /** `source:token` keys the family memory has seen carry this family. */
  known?: Set<string>;
  /** Catalog industries this family concentrates in. Empty means no hint. */
  industries?: Set<string>;
  /** source -> rank; lower is read earlier. A missing source is unranked. */
  sourceRank?: Map<string, number>;
}

/**
 * Boards that must be observed for a family before a source may be ranked by it.
 *
 * Ranking on one remembered board would be ranking on an accident. This is not
 * a confidence interval and does not pretend to be — it is the threshold below
 * which the honest answer is "no opinion", and a source with no opinion keeps
 * its catalog position rather than being pushed to the back.
 */
export const MIN_SOURCE_OBSERVATIONS = 5;

/**
 * A source order for a family, from what past sweeps actually matched.
 *
 * Density, not count: `join` catalogues 23,823 boards and `lever` 2,611, so
 * ranking on raw matches would rank on catalog size and put the largest
 * platform first for every family alike. Dividing by the boards catalogued for
 * that source asks the question that matters — of the boards we could read
 * here, what share have ever carried this role?
 *
 * **The known bias, stated rather than hidden:** matches can only be recorded
 * for boards that were read, and boards are read in catalog order, so a source
 * that has historically been read early accumulates more observations than one
 * that has not. This ordering therefore has a mild tendency to keep whatever it
 * already prefers. Two things bound it: the observation floor keeps a single
 * lucky read from creating a rank at all, and — because this only ever reorders
 * — an exhaustive sweep still reaches every board and records matches on the
 * boards the ordering deprioritised. It is a hint that improves as it is used,
 * not a decision that closes over itself.
 */
export function sourceRankFromMemory(
  observed: Map<string, number>,
  catalogued: Map<string, number>,
  minObservations = MIN_SOURCE_OBSERVATIONS,
): Map<string, number> {
  const scored: Array<{ source: string; density: number }> = [];
  for (const [source, count] of observed) {
    if (count < minObservations) continue;
    const total = catalogued.get(source) ?? 0;
    if (total <= 0) continue;
    scored.push({ source, density: count / total });
  }
  // Highest density first; equal densities keep a stable, name-ordered rank so
  // two runs of the same memory produce the same sweep.
  scored.sort((a, b) => b.density - a.density || a.source.localeCompare(b.source));
  return new Map(scored.map((entry, rank) => [entry.source, rank]));
}

/**
 * The same rows, in the order they should be read.
 *
 * Guaranteed a permutation: the output contains every input row exactly once,
 * including duplicates if the caller passed any. Nothing is dropped, ever —
 * that guarantee is the reason this is a separate pure function with its own
 * property test rather than a sort inlined into the sweep.
 */
export function orderSweepSlice<T extends OrderableRow>(rows: T[], signals: SweepOrderSignals = {}): T[] {
  const known = signals.known ?? new Set<string>();
  const industries = signals.industries ?? new Set<string>();
  const sourceRank = signals.sourceRank ?? new Map<string, number>();
  // Nothing to say about any row: hand the slice back untouched. Cheap, but
  // mostly it is a promise — an unrecognised role is swept in catalog order,
  // not in some other family's idea of a good order.
  if (!known.size && !industries.size && !sourceRank.size) return rows;

  const ranked = rows.map((row, at) => {
    const tier = known.has(`${row.source}:${row.token}`)
      ? 0
      : industries.size && row.industry && industries.has(row.industry)
        ? 1
        : 2;
    // Known boards keep catalog order among themselves. They are already the
    // strongest signal there is, and a platform average has no business
    // reordering per-board evidence.
    const rank = tier === 0 ? 0 : (sourceRank.get(row.source) ?? Number.MAX_SAFE_INTEGER);
    return { row, at, tier, rank };
  });

  // The `at` tiebreak is belt and braces: Array.prototype.sort has been stable
  // since ES2019, and ties are already in `at` order, so it can never change
  // the result. It is kept because the guarantee it restates is the one this
  // whole module is for — the same memory must sweep in the same order twice,
  // or `start_offset` means nothing — and an implicit dependency on a language
  // guarantee is worth one explicit line. A mutant here survives for the same
  // reason: there is no input that distinguishes it.
  ranked.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.at - b.at);
  return ranked.map((entry) => entry.row);
}

/** The board identity alone, for a caller that only needs somewhere to fetch. */
export function toBoardRefs(rows: OrderableRow[]): BoardRef[] {
  return rows.map(({ source, token }) => ({ source, token }) as BoardRef);
}
