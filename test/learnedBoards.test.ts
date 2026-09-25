import test from "node:test";
import assert from "node:assert/strict";
import { rec } from "../src/core/json.js";
import fc from "fast-check";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  LEARNED_BOARDS_MAX,
  learnedContribution,
  learnedEnabled,
  learnedFromCatalogRows,
  learnedPath,
  mergeContributions,
  mergeLearned,
  parseLearned,
  pruneLearned,
  readLearned,
  recordLearnedBoards,
  resetLearnedCache,
  serializeLearned,
} from "../src/core/learnedBoards.js";
import type { LearnedBoard } from "../src/core/learnedBoards.js";
import type { CatalogRow } from "../src/core/catalog.js";

const T1 = Date.parse("2026-08-01T00:00:00Z");
const T2 = Date.parse("2026-08-26T00:00:00Z");

/**
 * Fixture tokens must be ones the shipped catalog will never hold.
 *
 * These tests used "bjs-fixture-alpha", which turned out to be a real Zoho board — and
 * the moment it was promoted into the catalog, recordLearnedBoards correctly
 * skipped it (the store keeps only what the catalog lacks) and five tests began
 * failing on a working product. A fixture that a real dataset can collide with
 * is a time bomb, so the tokens here are deliberately unclaimable.
 */
function board(token: string, seen = T1, source = "zoho"): LearnedBoard {
  return {
    source,
    token,
    name: token,
    first_seen: new Date(seen).toISOString(),
    last_seen: new Date(seen).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// The record itself: boards, and never postings
// ---------------------------------------------------------------------------

test("a learned record holds board identity and nothing about a posting", () => {
  const [line] = serializeLearned([board("bjs-fixture-alpha")])
    .trim()
    .split("\n");
  const parsed = rec(JSON.parse(line!));
  assert.deepEqual(Object.keys(parsed).sort(), ["first_seen", "last_seen", "name", "source", "token"]);
  // The line that keeps this a hint index rather than a job database.
  const text = line!.toLowerCase();
  for (const forbidden of ["title", "posted_at", "salary", "apply_url", "snippet"]) {
    assert.equal(text.includes(forbidden), false, `a learned board must not carry ${forbidden}`);
  }
});

test("records round-trip through the file format", () => {
  const boards = [board("bjs-fixture-alpha"), board("bjs-fixture-beta", T2, "greenhouse")];
  assert.deepEqual(parseLearned(serializeLearned(boards)), boards);
});

test("a corrupt line is skipped rather than losing the whole file", () => {
  // Append-only means a half-written line is possible; one bad line must not
  // cost every board learned before it.
  const text = [
    JSON.stringify(board("bjs-fixture-alpha")),
    "{not json",
    "",
    JSON.stringify({ source: "zoho" }),
    JSON.stringify(board("bjs-fixture-beta")),
  ].join("\n");
  assert.deepEqual(
    parseLearned(text).map((b) => b.token),
    ["bjs-fixture-alpha", "bjs-fixture-beta"],
  );
});

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

test("seeing a board again keeps its first sighting and moves its last", () => {
  const merged = mergeLearned([board("bjs-fixture-alpha", T1)], [board("bjs-fixture-alpha", T2)], T2);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.first_seen, new Date(T1).toISOString());
  assert.equal(merged[0]?.last_seen, new Date(T2).toISOString());
});

test("the same token on two platforms is two boards", () => {
  const merged = mergeLearned(
    [board("bjs-fixture-beta", T1, "zoho")],
    [board("bjs-fixture-beta", T1, "greenhouse")],
    T2,
  );
  assert.equal(merged.length, 2);
});

test("a later sighting with a real name replaces a placeholder one", () => {
  const anonymous = { ...board("bjs-fixture-alpha"), name: "" };
  const merged = mergeLearned([anonymous], [{ ...board("bjs-fixture-alpha", T2), name: "Fixture Alpha" }], T2);
  assert.equal(merged[0]?.name, "Fixture Alpha");
});

test("a board with no token is never recorded", () => {
  assert.deepEqual(mergeLearned([], [board("")], T2), []);
  assert.deepEqual(mergeLearned([], [board("   ")], T2), []);
});

test("the newest sightings survive the cap, and the stalest are dropped", () => {
  const many = Array.from({ length: LEARNED_BOARDS_MAX + 10 }, (_, i) => board(`t${i}`, T1 + i * 1000));
  const pruned = pruneLearned(many);
  assert.equal(pruned.length, LEARNED_BOARDS_MAX);
  assert.equal(
    pruned.some((b) => b.token === "t0"),
    false,
    "the stalest goes first",
  );
  assert.equal(
    pruned.some((b) => b.token === `t${LEARNED_BOARDS_MAX + 9}`),
    true,
    "the freshest stays",
  );
});

// ---------------------------------------------------------------------------
// Feeding the catalog
// ---------------------------------------------------------------------------

test("learned boards become catalog rows with no industry or country claimed", () => {
  // The dataset knows a company's industry; a board we merely reached does not,
  // and inventing one would make it match filters it has no business matching.
  const rows = learnedFromCatalogRows([board("bjs-fixture-alpha")]);
  assert.deepEqual(rows, [
    { source: "zoho", token: "bjs-fixture-alpha", name: "bjs-fixture-alpha", industry: "", country: "" },
  ]);
});

test("a learned board is filtered out by an industry filter, never falsely into one", () => {
  const rows = learnedFromCatalogRows([board("bjs-fixture-alpha")]);
  assert.equal(rows[0]?.industry, "", "an unknown industry must stay unknown");
});

// ---------------------------------------------------------------------------
// The file on disk
// ---------------------------------------------------------------------------

test("recording a board makes it readable by the next run", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha", name: "Fixture Alpha" }], { path, now: T2 });
  const read = readLearned(path);
  assert.equal(read.length, 1);
  assert.equal(read[0]?.token, "bjs-fixture-alpha");
  assert.equal(read[0]?.first_seen, new Date(T2).toISOString());
});

test("recording is additive across runs, and a repeat does not duplicate", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  // Both tokens are absent from the shipped export, which is now the only kind
  // of board the store keeps — `ashby:second-nature` used to stand here and is
  // in the catalog, so it is filtered before it can be recorded.
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], { path, now: T1 });
  recordLearnedBoards([{ source: "ashby", token: "unshipped-board" }], { path, now: T2 });
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], { path, now: T2 });
  const read = readLearned(path);
  assert.deepEqual(read.map((b) => b.token).sort(), ["bjs-fixture-alpha", "unshipped-board"]);
  const numentica = read.find((b) => b.token === "bjs-fixture-alpha")!;
  assert.equal(numentica.first_seen, new Date(T1).toISOString(), "the first sighting is kept");
  assert.equal(numentica.last_seen, new Date(T2).toISOString());
});

test("a name the board states replaces a guessed one, and the correction survives a re-read", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  const shipped = () => false;
  recordLearnedBoards([{ source: "zoho", token: "zzfixture-hello", name: "Hello Starling" }], {
    path,
    now: T1,
    shipped,
  });
  recordLearnedBoards([{ source: "zoho", token: "zzfixture-hello", name: "Hello" }], { path, now: T2, shipped });
  assert.equal(readLearned(path)[0]?.name, "Hello Starling", "a name that is only another guess does not replace one");

  recordLearnedBoards([{ source: "zoho", token: "zzfixture-hello", name: "Hitch", nameFromBoard: true }], {
    path,
    now: T2,
    shipped,
  });
  resetLearnedCache();
  const read = readLearned(path);
  assert.equal(read.length, 1);
  assert.equal(read[0]?.name, "Hitch");
  assert.equal(read[0]?.first_seen, new Date(T1).toISOString(), "the first sighting is kept");
});

test("a stated name that is already the known name writes nothing, and a nameless board is filled in without a write", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  const shipped = () => false;
  recordLearnedBoards([{ source: "zoho", token: "zzfixture-same", name: "Same Co" }], { path, now: T1, shipped });
  recordLearnedBoards([{ source: "zoho", token: "zzfixture-blank" }], { path, now: T1, shipped });
  const before = readFileSync(path, "utf8");
  assert.ok(before.includes('"name":""'), "a board seen with no name is kept with an empty one");

  recordLearnedBoards([{ source: "zoho", token: "zzfixture-same", name: "Same Co", nameFromBoard: true }], {
    path,
    now: T2,
    shipped,
  });
  recordLearnedBoards([{ source: "zoho", token: "zzfixture-blank", name: "Blank Co" }], { path, now: T2, shipped });
  assert.equal(readFileSync(path, "utf8"), before, "neither sighting is worth a disk write");
  assert.equal(readLearned(path).find((b) => b.token === "zzfixture-blank")?.name, "Blank Co");
});

test("a board the shipped catalog already holds is not learned again", () => {
  // The store is the other half of the catalog: what the export lacks. A sweep
  // reads the export, so without this it re-learned every board it read — one
  // run left 19,991 redundant entries against 6 novel ones, and the LRU then
  // evicted 67 of that run's 69 discoveries. The cap was spent on redundancy.
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  const shipped = (key: string) => key === "ashby:second-nature";

  recordLearnedBoards(
    [
      { source: "ashby", token: "second-nature" },
      { source: "zoho", token: "bjs-fixture-alpha" },
    ],
    { path, now: T1, shipped },
  );

  assert.deepEqual(
    readLearned(path).map((b) => `${b.source}:${b.token}`),
    ["zoho:bjs-fixture-alpha"],
    "only the board the export does not have is worth remembering",
  );
});

test("a run that learns only boards the catalog has writes no file at all", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  recordLearnedBoards([{ source: "ashby", token: "second-nature" }], {
    path,
    now: T1,
    shipped: () => true,
  });
  assert.deepEqual(readLearned(path), [], "nothing new means nothing written");
});

test("reading a file that does not exist yields nothing rather than throwing", () => {
  assert.deepEqual(readLearned(join(mkdtempSync(join(tmpdir(), "bjs-learned-")), "absent.jsonl")), []);
});

test("an unwritable path is not an error a run should ever see", () => {
  // Learning is a side benefit; a read-only install must still work.
  const blocker = join(mkdtempSync(join(tmpdir(), "bjs-learned-blocked-")), "file");
  writeFileSync(blocker, "not a directory");
  assert.doesNotThrow(() =>
    recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], {
      path: join(blocker, "learned.jsonl"),
      now: T2,
    }),
  );
});

test("a corrupt file on disk does not stop new boards being learned", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  writeFileSync(path, "{garbage\n");
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], { path, now: T2 });
  assert.deepEqual(
    readLearned(path).map((b) => b.token),
    ["bjs-fixture-alpha"],
  );
});

test("recording nothing does not create a file", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  recordLearnedBoards([], { path, now: T2 });
  assert.equal(existsSync(path), false);
});

test("the file stays bounded no matter how many boards a run reaches", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned-boards.jsonl");
  const many = Array.from({ length: LEARNED_BOARDS_MAX + 500 }, (_, i) => ({ source: "zoho", token: `t${i}` }));
  recordLearnedBoards(many, { path, now: T2 });
  assert.equal(readLearned(path).length, LEARNED_BOARDS_MAX);
  assert.ok(readFileSync(path, "utf8").length > 0);
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const learnedArb = fc.record({
  source: fc.constantFrom("zoho", "ashby", "greenhouse", "lever"),
  token: fc.string({ minLength: 1, maxLength: 10 }),
  name: fc.string({ maxLength: 10 }),
});

test("property: merging is idempotent — a run that learns nothing new changes nothing", () => {
  fc.assert(
    fc.property(fc.array(learnedArb, { maxLength: 30 }), (incoming) => {
      const once = mergeLearned(
        [],
        incoming.map((b) => ({ ...b, first_seen: new Date(T1).toISOString(), last_seen: new Date(T1).toISOString() })),
        T1,
      );
      const twice = mergeLearned(once, once, T1);
      assert.deepEqual(twice, once);
    }),
  );
});

test("property: a merge never loses a board it already knew", () => {
  fc.assert(
    fc.property(
      fc.array(learnedArb, { maxLength: 20 }),
      fc.array(learnedArb, { maxLength: 20 }),
      (existing, incoming) => {
        const before = mergeLearned(
          [],
          existing.map((b) => ({ ...b, first_seen: "", last_seen: "" })),
          T1,
        );
        const after = mergeLearned(
          before,
          incoming.map((b) => ({ ...b, first_seen: "", last_seen: "" })),
          T2,
        );
        for (const board of before) {
          assert.ok(
            after.some((b) => b.source === board.source && b.token === board.token),
            "a board learned once must stay learned",
          );
        }
      },
    ),
  );
});

// ---------------------------------------------------------------------------
// Contributing learned boards back, so a release carries what people found
// ---------------------------------------------------------------------------

test("a contribution offers only boards the shipped catalog does not already have", () => {
  const shipped: CatalogRow[] = [
    {
      source: "ashby",
      token: "second-nature",
      name: "Second Nature",
      industry: "computer software",
      country: "united states",
    },
  ];
  const learned = [board("bjs-fixture-alpha"), { ...board("second-nature", T2, "ashby") }];
  const contribution = learnedContribution(learned, shipped);
  assert.deepEqual(
    contribution.map((c) => `${c.source}:${c.token}`),
    ["zoho:bjs-fixture-alpha"],
    "a board already in the export is not worth contributing",
  );
});

test("a contribution carries board identity and no trace of who searched for what", () => {
  // The privacy line: this file names companies, which is enough. It must not
  // also say what someone searched, or when they were job hunting.
  const [entry] = learnedContribution([board("bjs-fixture-alpha")], []);
  assert.deepEqual(Object.keys(entry!).sort(), ["name", "source", "token"]);
});

test("a board learned under two names is offered once, under the store's name for it", () => {
  // #84 listed BlueAlly twice; the later non-empty name wins, as in the store's own index.
  const unnamed = { ...board("blueally", T1, "smartrecruiters"), name: "" };
  const named = { ...board("blueally", T2, "smartrecruiters"), name: "BlueAlly" };
  assert.deepEqual(learnedContribution([unnamed, named], []), [
    { source: "smartrecruiters", token: "blueally", name: "BlueAlly" },
  ]);
  assert.deepEqual(
    learnedContribution([named, unnamed], []).map((c) => c.name),
    ["BlueAlly"],
    "a later line with no name does not erase an earlier one",
  );
});

test("a fresh read of a file holding a board twice returns it once", () => {
  // A process that hadn't loaded the index read raw lines, so a board appended twice came back twice.
  const path = join(mkdtempSync(join(tmpdir(), "bjs-learned-dup-")), "learned.jsonl");
  writeFileSync(
    path,
    serializeLearned([
      { ...board("blueally", T1, "smartrecruiters"), name: "" },
      board("other", T1, "zoho"),
      { ...board("blueally", T2, "smartrecruiters"), name: "BlueAlly" },
    ]),
  );
  const read = readLearned(path);
  assert.deepEqual(
    read.map((b) => `${b.source}:${b.token} ${b.name}`),
    ["smartrecruiters:blueally BlueAlly", "zoho:other other"],
  );
  assert.equal(read[0]!.first_seen, new Date(T1).toISOString(), "the first sighting is kept");
  assert.equal(read[0]!.last_seen, new Date(T2).toISOString(), "the last sighting moves");
});

test("contributions are ordered so two people's files diff cleanly", () => {
  const learned = [board("zeta", T2, "zoho"), board("alpha", T1, "ashby"), board("beta", T1, "zoho")];
  assert.deepEqual(
    learnedContribution(learned, []).map((c) => `${c.source}:${c.token}`),
    ["ashby:alpha", "zoho:beta", "zoho:zeta"],
  );
});

test("contributed boards merge into an export without claiming an industry", () => {
  const dataset = [
    {
      source: "ashby" as const,
      token: "second-nature",
      name: "Second Nature",
      industry: "computer software",
      country: "united states",
    },
  ];
  const merged = mergeContributions(dataset, [{ source: "zoho", token: "bjs-fixture-alpha", name: "Fixture Alpha" }]);
  assert.equal(merged.length, 2);
  const numentica = merged.find((r) => r.token === "bjs-fixture-alpha")!;
  assert.equal(numentica.industry, "", "a contributed board's industry is unknown, not guessed");
  assert.equal(numentica.country, "");
});

test("a contribution never overwrites what the dataset already knows", () => {
  const dataset = [
    {
      source: "ashby" as const,
      token: "second-nature",
      name: "Second Nature",
      industry: "computer software",
      country: "united states",
    },
  ];
  const merged = mergeContributions(dataset, [{ source: "ashby", token: "second-nature", name: "SECOND NATURE LLC" }]);
  assert.deepEqual(merged, dataset, "the dataset row wins: it carries an industry and a country");
});

test("a malformed contribution file is rejected rather than half-merged", () => {
  assert.throws(() => mergeContributions([], [{ source: "", token: "x" } as never]), /source/i);
  assert.throws(() => mergeContributions([], [{ source: "zoho", token: "" } as never]), /token/i);
});

// ---------------------------------------------------------------------------
// Cost: recording must not re-read the whole file every time
// ---------------------------------------------------------------------------

test("recording a board already known does not rewrite the file", () => {
  // The regression this guards: every expand_boards call re-read, merged and
  // rewrote a three-megabyte file, which cost about a second per fifty boards
  // and grew worse as the file did.
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned.jsonl");
  resetLearnedCache();
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], { path, now: T1 });
  const first = statSync(path).mtimeMs;
  const size = statSync(path).size;

  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha" }], { path, now: T1 });
  assert.equal(statSync(path).size, size, "nothing new, nothing written");
  assert.equal(statSync(path).mtimeMs, first);
});

test("a new board is appended, not written out with everything before it", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned.jsonl");
  resetLearnedCache();
  recordLearnedBoards(
    Array.from({ length: 50 }, (_, i) => ({ source: "ashby", token: `b${i}` })),
    { path, now: T1 },
  );
  const before = readFileSync(path, "utf8");
  recordLearnedBoards([{ source: "ashby", token: "brand-new" }], { path, now: T2 });
  const after = readFileSync(path, "utf8");
  assert.ok(after.startsWith(before), "what was there is untouched; the new board is appended");
  assert.equal(after.slice(before.length).trim().includes("brand-new"), true);
});

test("what is learned in one call is visible to the next without re-reading disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned.jsonl");
  resetLearnedCache();
  recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha", name: "Fixture Alpha" }], { path, now: T1 });
  const read = readLearned(path);
  assert.equal(read.length, 1);
  assert.equal(read[0]?.name, "Fixture Alpha");
});

test("an appended file that has grown past the cap is compacted, not left to grow", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-learned-"));
  const path = join(dir, "learned.jsonl");
  resetLearnedCache();
  // Append-only means repeats accumulate on disk even though the set is bounded.
  for (let i = 0; i < 40; i++) {
    recordLearnedBoards(
      Array.from({ length: 60 }, (_, n) => ({ source: "ashby", token: `t${n}` })),
      { path, now: T1 + i, max: 50 },
    );
  }
  assert.ok(readFileSync(path, "utf8").split("\n").filter(Boolean).length <= 100, "the file is kept near the cap");
  assert.ok(readLearned(path).length <= 50);
});

// ---------------------------------------------------------------------------
// Mutation-driven. Stryker on this file left 131 mutants alive; the ones below
// are the survivors that guard behaviour rather than wording — the cap
// boundaries, the off switch, the record guard, and the LRU's ordering key.
// Each test names the mutant it exists to kill.
// ---------------------------------------------------------------------------

test("the cap keeps exactly max, and prunes only past it", () => {
  // Kills `boards.length <= max` -> `<`, and the branch being forced false.
  const at = Array.from({ length: 5 }, (_, i) => board(`t${i}`, T1 + i * 1000));
  // Order, not length: under `<` the cap still returns five boards, but it has
  // sorted them. Returning the input untouched is the actual contract.
  assert.deepEqual(
    pruneLearned(at, 5).map((b) => b.token),
    ["t0", "t1", "t2", "t3", "t4"],
    "exactly at the cap, the input comes back untouched and unsorted",
  );
  const over = Array.from({ length: 6 }, (_, i) => board(`t${i}`, T1 + i * 1000));
  assert.equal(pruneLearned(over, 5).length, 5, "one past the cap, one is dropped");
  assert.equal(
    pruneLearned(over, 5).some((b) => b.token === "t0"),
    false,
    "and the one dropped is the stalest",
  );
});

test("a board with no last_seen is the first to be pruned, not the last", () => {
  // Kills `b.last_seen || "0"` -> `&&`. Under that mutant the fallback becomes
  // the empty string, Date.parse gives NaN, and the ordering silently collapses.
  const undatedBoard = { ...board("undated"), last_seen: "" };
  const kept = pruneLearned([undatedBoard, board("recent", T2), board("older", T1)], 2);
  assert.deepEqual(
    kept.map((b) => b.token),
    ["recent", "older"],
    "the dated boards survive in recency order and the undated one goes",
  );
});

test("BJS_LEARNED_BOARDS=off disables recording and is not treated as a path", () => {
  // Kills `configured !== "off"` -> forced true (which would use "off" as a
  // filename) and `learnedEnabled` -> forced true.
  const original = process.env.BJS_LEARNED_BOARDS;
  try {
    process.env.BJS_LEARNED_BOARDS = "off";
    assert.equal(learnedEnabled(), false, "off means off");
    assert.equal(learnedPath().endsWith("/off"), false, '"off" is a switch, never a path');
    assert.match(learnedPath(), /learned-boards\.jsonl$/);

    process.env.BJS_LEARNED_BOARDS = join(tmpdir(), "somewhere.jsonl");
    assert.equal(learnedEnabled(), true, "any other value enables it");
    assert.match(learnedPath(), /somewhere\.jsonl$/);
  } finally {
    if (original === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = original;
  }
});

test("an explicit path records even when the off switch is set", () => {
  // Kills `!opts.path && !learnedEnabled()` -> `||`. Under that mutant an
  // explicit path is ignored whenever the env switch is off, which would make
  // the test suite's own isolation silently record nothing.
  const original = process.env.BJS_LEARNED_BOARDS;
  const dir = mkdtempSync(join(tmpdir(), "bjs-off-"));
  const path = join(dir, "learned.jsonl");
  try {
    process.env.BJS_LEARNED_BOARDS = "off";
    recordLearnedBoards([{ source: "zoho", token: "bjs-fixture-alpha", name: "Alpha" }], {
      path,
      now: T1,
      shipped: () => false,
    });
    assert.equal(readLearned(path).length, 1, "the caller's path wins over the env switch");
  } finally {
    if (original === undefined) delete process.env.BJS_LEARNED_BOARDS;
    else process.env.BJS_LEARNED_BOARDS = original;
  }
});

test("a sighting missing either half of its identity is skipped", () => {
  // Kills `!token || !sighting.source` -> `&&`, which would record a board with
  // no source — unaddressable, and poison in a contribution file.
  const dir = mkdtempSync(join(tmpdir(), "bjs-half-"));
  const path = join(dir, "learned.jsonl");
  recordLearnedBoards(
    [
      { source: "zoho", token: "   " } as never,
      { source: "", token: "bjs-fixture-beta" } as never,
      { source: "zoho", token: "bjs-fixture-alpha" },
    ],
    { path, now: T1, shipped: () => false },
  );
  assert.deepEqual(
    readLearned(path).map((b) => `${b.source}:${b.token}`),
    ["zoho:bjs-fixture-alpha"],
    "only the sighting with both a source and a real token is kept",
  );
});

test("the file is compacted past the cap, not at it", () => {
  // Kills `index.size > max` -> `>=`.
  const dir = mkdtempSync(join(tmpdir(), "bjs-cap-"));
  const path = join(dir, "learned.jsonl");
  const three = [0, 1, 2].map((i) => ({ source: "zoho" as const, token: `cap${i}` }));
  recordLearnedBoards(three, { path, now: T1, max: 3, shipped: () => false });
  assert.equal(readLearned(path).length, 3, "exactly at the cap, everything is kept");

  recordLearnedBoards([{ source: "zoho", token: "cap3" }], { path, now: T2, max: 3, shipped: () => false });
  assert.equal(readLearned(path).length, 3, "past the cap the store stays bounded");
  assert.equal(
    readLearned(path).some((b) => b.token === "cap3"),
    true,
    "and the newest sighting is the one that survives",
  );
});

test("a blank token already in the store is dropped on merge, not carried forward", () => {
  // Kills the trim in mergeLearned's guard over *existing*. The blank-token
  // test above it only exercises the incoming side, which is a different line.
  const stored = { ...board("   ") };
  assert.deepEqual(mergeLearned([stored], [], T2), [], "a bad row already on disk is not preserved");
  assert.deepEqual(
    mergeLearned([stored, board("bjs-fixture-alpha")], [], T2).map((b) => b.token),
    ["bjs-fixture-alpha"],
    "and it does not take a good row down with it",
  );
});

test("a contribution never includes a board with a blank token", () => {
  // Kills the `b.token.trim()` method call in learnedContribution's filter.
  const contribution = learnedContribution([{ ...board("   ") }, board("bjs-fixture-alpha")], [] as CatalogRow[]);
  assert.deepEqual(
    contribution.map((c) => c.token),
    ["bjs-fixture-alpha"],
  );
});

test("mergeContributions rejects a whitespace token rather than shipping it", () => {
  // Kills the optional chaining and the trim in the guard.
  assert.throws(
    () => mergeContributions([], [{ source: "zoho", token: "   " } as never]),
    /no token/,
    "a blank token is refused by name",
  );
  assert.throws(() => mergeContributions([], [{ token: "orphan" } as never]), /no source/);
});

test("an excluded board cannot be contributed back into the catalog", () => {
  // A contribution file comes from whoever ran a sweep. Without this guard any
  // user who reached ashby:careerswift.ai would hand it straight back, and the
  // decision to keep it out would have to be made again every release.
  const merged = mergeContributions([], [
    { source: "ashby", token: "careerswift.ai", name: "Careerswift.ai" },
    { source: "lever", token: "jobgether", name: "Jobgether" },
    { source: "ashby", token: "bjs-fixture-alpha", name: "Fixture Alpha" },
  ] as never);
  assert.deepEqual(
    merged.map((r) => `${r.source}:${r.token}`),
    ["ashby:bjs-fixture-alpha"],
    "both excluded boards are refused; the ordinary one is kept",
  );
});
