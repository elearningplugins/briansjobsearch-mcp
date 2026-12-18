import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordLearnedBoards, resetLearnedCache, parseLearned } from "../src/core/learnedBoards.js";
import { recordFamilyMatches, resetFamilyMemory, FAMILY_MEMORY_MAX } from "../src/core/familyMemory.js";
import { whenAppendsSettled } from "../src/core/compactFile.js";

// Review finding 26: a process compacting a shared JSONL file rewrote it from its own memory, discarding lines another session had appended since it loaded.

const POSIX = process.platform !== "win32";
const at = (minute: number) => Date.UTC(2026, 11, 1, 0, minute);
const sighting = (token: string) => ({ source: "greenhouse", token, name: token });

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), "bjs-compact-"));
}

/** Another session's append, written straight to the file this process already loaded. */
function otherSessionLearned(path: string, token: string, minute: number): void {
  const stamp = new Date(at(minute)).toISOString();
  appendFileSync(
    path,
    JSON.stringify({ source: "greenhouse", token, name: token, first_seen: stamp, last_seen: stamp }) + "\n",
  );
}

const tokensIn = (path: string) => parseLearned(readFileSync(path, "utf8")).map((b) => b.token);
const opts = (path: string, minute: number) => ({ path, now: at(minute), max: 3, shipped: () => false });

test("compaction keeps boards another session appended after this one loaded the file", () => {
  resetLearnedCache();
  const path = join(freshDir(), "learned.jsonl");
  recordLearnedBoards([sighting("a1")], opts(path, 1));
  recordLearnedBoards([sighting("a2")], opts(path, 2));
  otherSessionLearned(path, "b1", 10);
  recordLearnedBoards([sighting("a3")], opts(path, 3));
  recordLearnedBoards([sighting("a4")], opts(path, 4));
  const kept = tokensIn(path);
  assert.ok(kept.includes("b1"), `the other session's newest board survived compaction: ${kept.join(",")}`);
  assert.equal(new Set(kept).size, kept.length, "one line per board after compaction");
  assert.equal(kept.length, 3, "and the cap still holds");
});

test("compaction replaces the file atomically and leaves nothing behind", () => {
  resetLearnedCache();
  const dir = freshDir();
  const path = join(dir, "learned.jsonl");
  for (let i = 1; i <= 5; i++) recordLearnedBoards([sighting(`t${i}`)], opts(path, i));
  assert.deepEqual(readdirSync(dir).sort(), ["learned.jsonl"], "no temporary or lock file is left");
  if (POSIX) assert.equal(statSync(path).mode & 0o777, 0o600, "the file is private to its owner");
});

test("a compaction already in progress elsewhere is waited out, and every board is written once it ends", async () => {
  resetLearnedCache();
  const path = join(freshDir(), "learned.jsonl");
  writeFileSync(`${path}.lock`, String(process.pid));
  for (let i = 1; i <= 5; i++) recordLearnedBoards([sighting(`t${i}`)], opts(path, i));
  // Review 0.4.7 finding 9: writing past a held lock let that compaction's rename erase the lines.
  assert.equal(
    existsSync(path) ? readFileSync(path, "utf8") : "",
    "",
    "nothing is written while another process holds the lock",
  );
  unlinkSync(`${path}.lock`);
  await whenAppendsSettled();
  assert.deepEqual(tokensIn(path).sort(), ["t1", "t2", "t3", "t4", "t5"], "every board arrives, none dropped");
});

test("a lock left by a crashed compaction does not block compaction for ever", () => {
  resetLearnedCache();
  const path = join(freshDir(), "learned.jsonl");
  const lock = `${path}.lock`;
  writeFileSync(lock, "12345");
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, old, old);
  for (let i = 1; i <= 5; i++) recordLearnedBoards([sighting(`t${i}`)], opts(path, i));
  assert.equal(tokensIn(path).length, 3, "the stale lock was cleared and the file compacted to the cap");
});

test("family memory compaction keeps matches another session appended", () => {
  resetFamilyMemory();
  const path = join(freshDir(), "matched.jsonl");
  const boards = Array.from({ length: FAMILY_MEMORY_MAX }, (_, i) => ({ source: "lever", token: `own${i}` }));
  recordFamilyMatches(boards as never, "qa", { path, now: at(1) });
  appendFileSync(
    path,
    JSON.stringify({ source: "lever", token: "theirs", family: "qa", last_matched: new Date(at(30)).toISOString() }) +
      "\n",
  );
  recordFamilyMatches([{ source: "lever", token: "one-more" }] as never, "qa", { path, now: at(2) });
  const tokens = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { token: string }).token);
  assert.ok(tokens.includes("theirs"), "the other session's newest match survived compaction");
  assert.ok(tokens.includes("one-more"));
  assert.ok(tokens.length <= FAMILY_MEMORY_MAX, "and the cap still holds");
});
