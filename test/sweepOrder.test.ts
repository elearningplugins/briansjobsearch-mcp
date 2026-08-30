import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { MIN_SOURCE_OBSERVATIONS, orderSweepSlice, sourceRankFromMemory } from "../src/core/sweepOrder.js";
import type { OrderableRow } from "../src/core/sweepOrder.js";
import { FAMILY_INDUSTRIES, industriesForFamily } from "../src/core/roleIndustries.js";
import { boardCountsBySource, loadCatalog } from "../src/core/catalog.js";

function row(source: string, token: string, industry?: string): OrderableRow {
  return industry === undefined ? { source, token } : { source, token, industry };
}

function tokens(rows: OrderableRow[]): string[] {
  return rows.map((r) => r.token);
}

// ---------------------------------------------------------------------------
// The guarantee everything else rests on
// ---------------------------------------------------------------------------

test("property: ordering is a permutation, never a filter", () => {
  // The one thing this must never do is lose a board. A sweep that reorders is
  // a sweep that finds the same jobs sooner; a sweep that drops rows is a
  // narrower search wearing the word "ordering", and it would report the same
  // "slice exhausted" either way.
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          source: fc.constantFrom("ashby", "lever", "greenhouse", "join"),
          token: fc.string({ minLength: 1, maxLength: 6 }),
          industry: fc.constantFrom("computer software", "construction", "", "hospital & health care"),
        }),
        { maxLength: 60 },
      ),
      fc.array(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 20 }),
      (rows, knownKeys) => {
        const ordered = orderSweepSlice(rows, {
          known: new Set(knownKeys),
          industries: new Set(["computer software"]),
          sourceRank: new Map([
            ["ashby", 0],
            ["lever", 1],
          ]),
        });
        assert.equal(ordered.length, rows.length);
        // Same multiset, not merely the same length: a sort that duplicated one
        // row and dropped another would pass a length check.
        const count = (list: OrderableRow[]) => {
          const seen = new Map<string, number>();
          for (const r of list) {
            const key = `${r.source}:${r.token}:${r.industry ?? ""}`;
            seen.set(key, (seen.get(key) ?? 0) + 1);
          }
          return seen;
        };
        assert.deepEqual(count(ordered), count(rows));
      },
    ),
  );
});

test("with nothing known about anything, the slice is handed back untouched", () => {
  // An unrecognised role must be swept in catalog order rather than in some
  // other family's idea of a good one. Identity, not merely equality: there is
  // no work to do and no reason to allocate 126,000 rows to prove it.
  const rows = [row("ashby", "a"), row("lever", "b"), row("join", "c")];
  assert.equal(orderSweepSlice(rows, {}), rows);
  assert.equal(orderSweepSlice(rows, { known: new Set(), industries: new Set() }), rows);
});

// ---------------------------------------------------------------------------
// The three signals, in the order they are worth
// ---------------------------------------------------------------------------

test("boards known to carry the family come first, in catalog order", () => {
  const rows = [row("ashby", "a"), row("lever", "b"), row("ashby", "c"), row("lever", "d")];
  const ordered = orderSweepSlice(rows, { known: new Set(["ashby:c", "lever:d"]) });
  assert.deepEqual(tokens(ordered), ["c", "d", "a", "b"]);
});

test("a per-board memory outranks a platform average", () => {
  // Family memory is evidence about this board; a source rank is a rate across
  // thousands of them. The board wins, and known boards keep catalog order
  // among themselves rather than being reshuffled by their platforms.
  const rows = [row("join", "known-1"), row("ashby", "fast"), row("join", "known-2")];
  const ordered = orderSweepSlice(rows, {
    known: new Set(["join:known-1", "join:known-2"]),
    sourceRank: new Map([["ashby", 0]]),
  });
  assert.deepEqual(tokens(ordered), ["known-1", "known-2", "fast"]);
});

test("industry comes next, and the rest keep their catalog order behind it", () => {
  const rows = [
    row("ashby", "dentist", "medical practice"),
    row("ashby", "software", "computer software"),
    row("ashby", "unknown"),
    row("ashby", "internet", "internet"),
  ];
  const ordered = orderSweepSlice(rows, { industries: new Set(["computer software", "internet"]) });
  assert.deepEqual(tokens(ordered), ["software", "internet", "dentist", "unknown"]);
});

test("a board whose industry the dataset never recorded is read, just later", () => {
  // A third of the catalog carries no industry. Treating that as "not a match"
  // for ordering is fine; treating it as a reason to skip the board would
  // quietly cut the catalog by a third.
  const rows = [row("ashby", "blank", ""), row("ashby", "software", "computer software")];
  const ordered = orderSweepSlice(rows, { industries: new Set(["computer software"]) });
  assert.deepEqual(tokens(ordered), ["software", "blank"]);
});

test("within a tier, ranked platforms are read before unranked ones", () => {
  const rows = [row("join", "j1"), row("lever", "l1"), row("ashby", "a1"), row("join", "j2")];
  const ordered = orderSweepSlice(rows, {
    sourceRank: new Map([
      ["ashby", 0],
      ["lever", 1],
    ]),
  });
  // Unranked join keeps catalog order among itself, behind both ranked ones.
  assert.deepEqual(tokens(ordered), ["a1", "l1", "j1", "j2"]);
});

test("equal ranks keep catalog order, so a sweep repeats and can be resumed", () => {
  // start_offset only means anything if the order is the same next time.
  const rows = [row("ashby", "a"), row("ashby", "b"), row("ashby", "c")];
  const ordered = orderSweepSlice(rows, { sourceRank: new Map([["ashby", 0]]) });
  assert.deepEqual(tokens(ordered), ["a", "b", "c"]);
});

// ---------------------------------------------------------------------------
// Turning a memory into a source order
// ---------------------------------------------------------------------------

test("sources are ranked by matches per board catalogued, not by raw matches", () => {
  // join catalogues nine times as many boards as lever. Ranking on the count
  // alone would put the biggest platform first for every family alike, which
  // is a fact about the catalog rather than about where the jobs are.
  const observed = new Map([
    ["join", 90],
    ["lever", 40],
  ]);
  const catalogued = new Map([
    ["join", 23_823],
    ["lever", 2_611],
  ]);
  assert.deepEqual([...sourceRankFromMemory(observed, catalogued).keys()], ["lever", "join"]);
});

test("a source with too few observations gets no rank rather than a lucky one", () => {
  const observed = new Map([
    ["ashby", MIN_SOURCE_OBSERVATIONS - 1],
    ["lever", MIN_SOURCE_OBSERVATIONS],
  ]);
  const catalogued = new Map([
    ["ashby", 10],
    ["lever", 10_000],
  ]);
  const rank = sourceRankFromMemory(observed, catalogued);
  // Ashby's density would have been the highest by far, off four boards.
  assert.deepEqual([...rank.keys()], ["lever"]);
});

test("a source the catalog no longer holds is not ranked on a division by zero", () => {
  const rank = sourceRankFromMemory(new Map([["gone", 50]]), new Map([["gone", 0]]));
  assert.equal(rank.size, 0);
});

test("equal densities rank in a stable order, so two runs sweep alike", () => {
  const observed = new Map([
    ["lever", 10],
    ["ashby", 10],
  ]);
  const catalogued = new Map([
    ["lever", 100],
    ["ashby", 100],
  ]);
  assert.deepEqual([...sourceRankFromMemory(observed, catalogued).keys()], ["ashby", "lever"]);
});

// ---------------------------------------------------------------------------
// The industry table
// ---------------------------------------------------------------------------

test("every industry named for a family actually occurs in the shipped catalog", () => {
  // A typo here is invisible at runtime: the family simply matches nothing and
  // the sweep quietly falls back to catalog order without saying so.
  const shipped = new Set(loadCatalog().map((row) => row.industry).filter(Boolean));
  const missing: string[] = [];
  for (const [family, industries] of Object.entries(FAMILY_INDUSTRIES)) {
    for (const industry of industries) {
      if (!shipped.has(industry)) missing.push(`${family}: ${industry}`);
    }
  }
  assert.deepEqual(missing, [], `industries not in the catalog: ${missing.join(", ")}`);
});

test("a horizontal family gets no industry hint, because every industry hires one", () => {
  // Recruiters, accountants and office managers work everywhere. An "order" for
  // them would push real answers back as often as forward, so there isn't one.
  for (const family of ["recruiter", "human resources", "executive assistant", "marketing", "account executive"]) {
    assert.equal(industriesForFamily(family).size, 0, family);
  }
  assert.equal(industriesForFamily(null).size, 0);
  assert.equal(industriesForFamily("underwater basket weaver").size, 0);
});

test("a software family is hinted towards software industries", () => {
  const industries = industriesForFamily("software engineer");
  assert.ok(industries.has("computer software"));
  assert.ok(industries.has("internet"));
  assert.equal(industries.has("hospital & health care"), false);
});

test("the shipped catalog has boards for every source it counts", () => {
  // boardCountsBySource is the denominator of every source rank; a source that
  // vanished from the export would otherwise divide by an absence.
  const counts = boardCountsBySource();
  assert.ok(counts.size > 0);
  for (const [source, count] of counts) assert.ok(count > 0, source);
});

test("known boards keep catalog order even when their platforms rank differently", () => {
  // Rank is a platform average; family memory is evidence about this board. A
  // known board must not be reshuffled by its platform's rate — and since rank
  // is only ever compared inside a tier, getting this wrong is invisible unless
  // two known boards sit on differently ranked platforms.
  const rows = [row("join", "k1"), row("ashby", "k2"), row("lever", "x")];
  const ordered = orderSweepSlice(rows, {
    known: new Set(["join:k1", "ashby:k2"]),
    sourceRank: new Map([
      ["ashby", 0],
      ["join", 1],
    ]),
  });
  assert.deepEqual(tokens(ordered), ["k1", "k2", "x"]);
});

test("a whole page of equally ranked boards keeps catalog order, not just a handful", () => {
  // Three elements can survive a broken tiebreak by luck: the sort barely moves
  // them. A page is fifty, and `start_offset` only means anything if the order
  // is the same next time.
  const rows = Array.from({ length: 50 }, (_, i) => row("ashby", `b${String(i).padStart(2, "0")}`));
  const ordered = orderSweepSlice(rows, { sourceRank: new Map([["ashby", 0]]) });
  assert.deepEqual(tokens(ordered), tokens(rows));
});
