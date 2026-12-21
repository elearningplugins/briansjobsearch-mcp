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
 *
 * There was a third — platforms ranked by how often their boards had carried
 * the family, per board catalogued — and measuring it is why it is not here.
 * Block-sorting a slice by source does not reorder a sweep so much as spend it:
 * the first thousand boards became 100% Ashby, and two live trials for Data
 * Engineer found *zero* jobs while the same sweep without the rank found
 * thirteen. A stratified survey then showed the rank was also estimating the
 * wrong thing — density in the family memory is density of boards *read*, and
 * ranked Lever last of the three platforms a random sample puts first.
 *
 * Source does carry real signal beyond industry (22.7% of Lever's software
 * boards carry a match against 2.0% of Join's), so this is worth redoing from
 * measured rates, interleaved rather than blocked. `npm run bench:sources` is
 * the survey that would calibrate it. It is not worth shipping from a biased
 * estimate that concentrates a whole sweep on one platform.
 *
 * Ties fall back to catalog order, so a sweep stays reproducible and
 * `start_offset` still means what it said last time.
 */

/** Anything with a board identity and, where the catalog knew one, an industry. */
export interface OrderableRow {
  source: string;
  token: string;
  industry?: string;
  name?: string;
}

export interface SweepOrderSignals {
  /** `source:token` keys the family memory has seen carry this family. */
  known?: Set<string>;
  /** Catalog industries this family concentrates in. Empty means no hint. */
  industries?: Set<string>;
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
  // Nothing to say about any row: hand the slice back untouched. Cheap, but
  // mostly it is a promise — an unrecognised role is swept in catalog order,
  // not in some other family's idea of a good order.
  if (!known.size && !industries.size) return rows;

  const ranked = rows.map((row, at) => {
    const tier = known.has(`${row.source}:${row.token}`)
      ? 0
      : industries.size && row.industry && industries.has(row.industry)
        ? 1
        : 2;
    return { row, at, tier };
  });

  // The `at` tiebreak is belt and braces: Array.prototype.sort has been stable
  // since ES2019, and ties are already in `at` order, so it can never change
  // the result. It is kept because the guarantee it restates is the one this
  // whole module is for — the same memory must sweep in the same order twice,
  // or `start_offset` means nothing — and an implicit dependency on a language
  // guarantee is worth one explicit line. A mutant here survives for the same
  // reason: there is no input that distinguishes it.
  ranked.sort((a, b) => a.tier - b.tier || a.at - b.at);
  return ranked.map((entry) => entry.row);
}

/** The board identity alone, for a caller that only needs somewhere to fetch. */
export function toBoardRefs(rows: OrderableRow[]): BoardRef[] {
  // The catalog's employer name travels with the board, so a reader whose feed names no employer can use it rather than a guess from the token.
  return rows.map(({ source, token, name }) => (name ? { source, token, name } : { source, token }) as BoardRef);
}
