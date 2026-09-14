import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { orderSweepSlice } from "../src/core/sweepOrder.js";
import type { OrderableRow } from "../src/core/sweepOrder.js";
import { FAMILY_INDUSTRIES, industriesForFamily } from "../src/core/roleIndustries.js";
import { roleFamily } from "../src/core/roleSynonyms.js";
import { loadCatalog } from "../src/core/catalog.js";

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

test("boards in the same tier keep catalog order, so a sweep repeats and can be resumed", () => {
  // start_offset only means anything if the order is the same next time.
  const rows = [row("ashby", "a", "internet"), row("ashby", "b", "internet"), row("ashby", "c", "internet")];
  const ordered = orderSweepSlice(rows, { industries: new Set(["internet"]) });
  assert.deepEqual(tokens(ordered), ["a", "b", "c"]);
});

test("every industry named for a family actually occurs in the shipped catalog", () => {
  // A typo here is invisible at runtime: the family simply matches nothing and
  // the sweep quietly falls back to catalog order without saying so.
  const shipped = new Set(
    loadCatalog()
      .map((row) => row.industry)
      .filter(Boolean),
  );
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

test("the titles the site is actually searched with all reach a family", () => {
  // Ordering can only help a role the server recognises, and "AI Engineer" —
  // one of the most-searched titles — reached no family at all, so it got no
  // widening and no ordering and fell through to a raw catalog crawl.
  const topSearches = [
    "Software Engineer",
    "Data Engineer",
    "Data Analyst",
    "Product Manager",
    "AI Engineer",
    "Business Analyst",
  ];
  for (const title of topSearches) {
    const family = roleFamily(title);
    assert.ok(family, `"${title}" reaches no role family`);
    assert.ok(industriesForFamily(family).size > 0, `"${title}" (${family}) has no industry hint`);
  }
});

test("the AI triggers do not fire on titles that merely contain their letters", () => {
  // "llm" is a whole-word trigger, so it must not fire on "html"; bare "ai" is
  // deliberately not a trigger for the same reason.
  assert.equal(roleFamily("HTML Developer"), "software engineer");
  assert.equal(roleFamily("Retail Associate"), null);
  assert.equal(roleFamily("Maintenance Technician"), "technician");
});
