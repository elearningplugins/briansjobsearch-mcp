import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FAMILY_MEMORY_MAX,
  boardsForFamily,
  orderByFamily,
  recordFamilyMatches,
  sourceCountsForFamily,
  resetFamilyMemory,
} from "../src/core/familyMemory.js";
import type { BoardRef } from "../src/core/expandBoards.js";

const T1 = Date.parse("2026-08-01T00:00:00Z");
const T2 = Date.parse("2026-08-26T00:00:00Z");

function fresh() {
  const path = join(mkdtempSync(join(tmpdir(), "bjs-family-")), "matched.jsonl");
  resetFamilyMemory();
  return path;
}

// ---------------------------------------------------------------------------
// What is remembered, and what must never be
// ---------------------------------------------------------------------------

test("a record is a board and a family, and nothing about the posting", () => {
  // This is the line. The board and the kind of role it carried are a hint;
  // the posting itself is a fact that belongs to the ATS and to nobody here.
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path, now: T1 });
  const line = readFileSync(path, "utf8").trim();
  assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ["family", "last_matched", "source", "token"]);
  for (const forbidden of ["title", "posted", "salary", "apply", "url", "company"]) {
    assert.equal(line.toLowerCase().includes(forbidden), false, `a family record must not carry ${forbidden}`);
  }
});

test("a board that carried a role is remembered against that family", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path, now: T1 });
  assert.deepEqual([...boardsForFamily("qa", { path })], ["ashby:acme"]);
  assert.deepEqual([...boardsForFamily("product", { path })], [], "a different family knows nothing");
});

test("one board can be known for several families", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path, now: T1 });
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "product", { path, now: T1 });
  assert.deepEqual([...boardsForFamily("qa", { path })], ["ashby:acme"]);
  assert.deepEqual([...boardsForFamily("product", { path })], ["ashby:acme"]);
});

test("a family nothing recognises is not recorded", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "acme" }], null, { path, now: T1 });
  assert.deepEqual([...boardsForFamily("qa", { path })], []);
});

// ---------------------------------------------------------------------------
// Ordering — the only thing this is allowed to do
// ---------------------------------------------------------------------------

test("boards known for the family are read first, and nothing is dropped", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "known" }], "qa", { path, now: T1 });
  const slice: BoardRef[] = [
    { source: "ashby", token: "a" },
    { source: "ashby", token: "known" },
    { source: "ashby", token: "b" },
  ];
  const ordered = orderByFamily(slice, "qa", { path });
  assert.deepEqual(ordered[0], { source: "ashby", token: "known" });
  assert.equal(ordered.length, slice.length, "ordering must never be filtering");
  for (const board of slice) {
    assert.ok(ordered.some((o) => o.token === board.token), "every board is still read");
  }
});

test("the order of everything else is left exactly as it was", () => {
  // A sweep pages a stable slice; shuffling the rest would break resuming.
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "b" }], "qa", { path, now: T1 });
  const slice: BoardRef[] = ["a", "b", "c", "d"].map((token) => ({ source: "ashby", token }));
  assert.deepEqual(
    orderByFamily(slice, "qa", { path }).map((b) => b.token),
    ["b", "a", "c", "d"],
  );
});

test("with no family, or nothing remembered, the slice is untouched", () => {
  const path = fresh();
  const slice: BoardRef[] = ["a", "b", "c"].map((token) => ({ source: "ashby", token }));
  assert.deepEqual(orderByFamily(slice, null, { path }), slice);
  assert.deepEqual(orderByFamily(slice, "qa", { path }), slice);
});

// ---------------------------------------------------------------------------
// Staleness and bounds
// ---------------------------------------------------------------------------

test("a board is remembered again rather than duplicated", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path, now: T1 });
  recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path, now: T2 });
  assert.equal([...boardsForFamily("qa", { path })].length, 1);
});

test("the memory is bounded, dropping what matched longest ago", () => {
  const path = fresh();
  for (let i = 0; i < FAMILY_MEMORY_MAX + 20; i++) {
    recordFamilyMatches([{ source: "ashby", token: `t${i}` }], "qa", { path, now: T1 + i * 1000 });
  }
  const known = boardsForFamily("qa", { path });
  assert.ok(known.size <= FAMILY_MEMORY_MAX);
  assert.equal(known.has("ashby:t0"), false, "the stalest goes first");
  assert.equal(known.has(`ashby:t${FAMILY_MEMORY_MAX + 19}`), true);
});

test("an unwritable path costs a caller nothing", () => {
  resetFamilyMemory();
  assert.doesNotThrow(() =>
    recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path: "/proc/nope/x.jsonl", now: T1 }),
  );
});

test("property: ordering is a permutation, never a filter", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "ashby", token: "k1" }, { source: "ashby", token: "k2" }], "qa", { path, now: T1 });
  fc.assert(
    fc.property(fc.array(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 30 }), (tokens) => {
      const slice: BoardRef[] = [...new Set(tokens)].map((token) => ({ source: "ashby" as const, token }));
      const ordered = orderByFamily(slice, "qa", { path });
      assert.equal(ordered.length, slice.length);
      assert.deepEqual([...ordered].map((b) => b.token).sort(), slice.map((b) => b.token).sort());
    }),
  );
});

// ---------------------------------------------------------------------------
// The same records, counted by platform
// ---------------------------------------------------------------------------

test("matches are countable per platform, so a source order can be derived", () => {
  // A per-board hint says "read this board first". It says nothing at all about
  // the boards nobody has ever read — which, on a first sweep, is all of them.
  // Counting the same records by platform is what generalises to those.
  const path = fresh();
  recordFamilyMatches(
    [
      { source: "lever", token: "a" },
      { source: "lever", token: "b" },
      { source: "greenhouse", token: "c" },
    ],
    "qa",
    { path, now: T1 },
  );
  const counts = sourceCountsForFamily("qa", { path });
  assert.equal(counts.get("lever"), 2);
  assert.equal(counts.get("greenhouse"), 1);
});

test("counting one family does not count another's boards", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "lever", token: "a" }], "qa", { path, now: T1 });
  recordFamilyMatches([{ source: "lever", token: "b" }], "nurse", { path, now: T1 });
  assert.equal(sourceCountsForFamily("qa", { path }).get("lever"), 1);
  assert.equal(sourceCountsForFamily("nurse", { path }).get("lever"), 1);
});

test("a board recorded twice is counted once, not twice", () => {
  // Records are keyed by family, source and token, so a board matched on every
  // sweep for a year is one observation and not three hundred.
  const path = fresh();
  recordFamilyMatches([{ source: "lever", token: "a" }], "qa", { path, now: T1 });
  recordFamilyMatches([{ source: "lever", token: "a" }], "qa", { path, now: T2 });
  assert.equal(sourceCountsForFamily("qa", { path }).get("lever"), 1);
});

test("an unrecognised family counts nothing rather than guessing", () => {
  const path = fresh();
  recordFamilyMatches([{ source: "lever", token: "a" }], "qa", { path, now: T1 });
  assert.equal(sourceCountsForFamily(null, { path }).size, 0);
  assert.equal(sourceCountsForFamily("underwater basket weaver", { path }).size, 0);
});
