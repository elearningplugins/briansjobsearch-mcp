import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { readFileSync, writeFileSync } from "node:fs";
import { tempDir } from "./helpers/tempDir.js";
import { join } from "node:path";
import { rec } from "../src/core/json.js";

import {
  FAMILY_MEMORY_MAX,
  FAMILY_MEMORY_MAX_AGE_DAYS,
  boardsForFamily,
  orderByFamily,
  recordFamilyMatches,
  resetFamilyMemory,
} from "../src/core/familyMemory.js";
import type { BoardRef } from "../src/core/expandBoards.js";

const DAY = 86_400_000;
// Relative to today, because a record older than FAMILY_MEMORY_MAX_AGE_DAYS no longer orders anything.
const T1 = Date.now() - 30 * DAY;
const T2 = Date.now() - 5 * DAY;

function fresh() {
  const path = join(tempDir("bjs-family-"), "matched.jsonl");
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
  assert.deepEqual(Object.keys(rec(JSON.parse(line))).sort(), ["family", "last_matched", "source", "token"]);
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
    assert.ok(
      ordered.some((o) => o.token === board.token),
      "every board is still read",
    );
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
  const stale = Array.from({ length: 20 }, (_, i) => ({ source: "ashby" as const, token: `t${i}` }));
  const recent = Array.from({ length: FAMILY_MEMORY_MAX }, (_, i) => ({
    source: "ashby" as const,
    token: `t${i + 20}`,
  }));
  recordFamilyMatches(stale, "qa", { path, now: T1 });
  recordFamilyMatches(recent, "qa", { path, now: T2 });
  const known = boardsForFamily("qa", { path });
  assert.ok(known.size <= FAMILY_MEMORY_MAX);
  assert.equal(known.has("ashby:t0"), false, "the stalest goes first");
  assert.equal(known.has(`ashby:t${FAMILY_MEMORY_MAX + 19}`), true);
});

test("a board not matched within a quarter is no longer read first", () => {
  const path = fresh();
  const now = Date.now();
  recordFamilyMatches([{ source: "ashby", token: "old" }], "qa", {
    path,
    now: now - (FAMILY_MEMORY_MAX_AGE_DAYS + 1) * DAY,
  });
  recordFamilyMatches([{ source: "ashby", token: "recent" }], "qa", { path, now: now - 10 * DAY });
  assert.deepEqual([...boardsForFamily("qa", { path, now })], ["ashby:recent"]);
  const slice: BoardRef[] = ["a", "old", "recent"].map((token) => ({ source: "ashby", token }));
  assert.deepEqual(
    orderByFamily(slice, "qa", { path, now }).map((b) => b.token),
    ["recent", "a", "old"],
  );
});

test("a board that keeps matching is kept, though it was first matched long ago", () => {
  const path = fresh();
  const now = Date.now();
  recordFamilyMatches([{ source: "ashby", token: "steady" }], "qa", { path, now: now - 200 * DAY });
  recordFamilyMatches([{ source: "ashby", token: "steady" }], "qa", { path, now: now - 120 * DAY });
  recordFamilyMatches([{ source: "ashby", token: "steady" }], "qa", { path, now: now - 40 * DAY });
  // A new process reads only what reached the file.
  resetFamilyMemory();
  assert.deepEqual([...boardsForFamily("qa", { path, now })], ["ashby:steady"]);
});

test("a board matched every ten days survives a restart, though each match came soon after the last", () => {
  const path = fresh();
  const now = Date.now();
  // Each match is under the refresh age after the one before, but more than that after the last one written.
  for (let day = 100; day >= 0; day -= 10)
    recordFamilyMatches([{ source: "ashby", token: "regular" }], "qa", { path, now: now - day * DAY });
  resetFamilyMemory();
  assert.deepEqual([...boardsForFamily("qa", { path, now })], ["ashby:regular"]);
  const written = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => Date.parse(String(rec(JSON.parse(line)).last_matched)));
  assert.ok(now - Math.max(...written) < 30 * DAY, "the file holds a match from the last month");
  assert.ok(written.length <= 5, `a write about once a month, not one per match: ${written.length}`);
});

test("records past the window are dropped from the file when it is next rewritten", () => {
  const path = fresh();
  const now = Date.now();
  const old = new Date(now - (FAMILY_MEMORY_MAX_AGE_DAYS + 30) * DAY).toISOString();
  writeFileSync(
    path,
    [
      JSON.stringify({ source: "ashby", token: "gone", family: "qa", last_matched: old }),
      JSON.stringify({ source: "ashby", token: "undated", family: "qa", last_matched: "" }),
    ].join("\n") + "\n",
  );
  recordFamilyMatches([{ source: "ashby", token: "new" }], "qa", { path, now });
  const tokens = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => rec(JSON.parse(line)).token);
  assert.deepEqual(tokens, ["new"]);
});

test("an unwritable path costs a caller nothing", () => {
  resetFamilyMemory();
  const blocker = join(tempDir("bjs-family-blocked-"), "file");
  writeFileSync(blocker, "not a directory");
  assert.doesNotThrow(() =>
    recordFamilyMatches([{ source: "ashby", token: "acme" }], "qa", { path: join(blocker, "x.jsonl"), now: T1 }),
  );
});

test("property: ordering is a permutation, never a filter", () => {
  const path = fresh();
  recordFamilyMatches(
    [
      { source: "ashby", token: "k1" },
      { source: "ashby", token: "k2" },
    ],
    "qa",
    { path, now: T1 },
  );
  fc.assert(
    fc.property(fc.array(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 30 }), (tokens) => {
      const slice: BoardRef[] = [...new Set(tokens)].map((token) => ({ source: "ashby" as const, token }));
      const ordered = orderByFamily(slice, "qa", { path });
      assert.equal(ordered.length, slice.length);
      assert.deepEqual([...ordered].map((b) => b.token).sort(), slice.map((b) => b.token).sort());
    }),
  );
});
