import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { appendUnderLock, compactUnderLock } from "../src/core/compactFile.js";

// Staff review finding 13: the lock serialized compactors only, so an append landing between a compactor's read and its rename was discarded.

const child = fileURLToPath(new URL("./helpers/compactChild.js", import.meta.url));

function run(args: string[]): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [child, ...args], { stdio: "ignore" });
    proc.on("error", reject);
    proc.on("exit", resolve);
  });
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test(
  "an append from another process while a compaction is between read and rename is kept",
  { timeout: 20_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bjs-compact-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "state.jsonl");
    writeFileSync(path, "b\na\n");

    const compactor = run(["compact", path]);
    await until(() => existsSync(`${path}.ready`), "the compactor to take its snapshot");
    const appender = run(["append", path, "c"]);
    // Long enough for an uncoordinated append to land before the rename.
    await new Promise((r) => setTimeout(r, 300));
    writeFileSync(`${path}.go`, "");
    assert.equal(await compactor, 0);
    assert.equal(await appender, 0);

    assert.deepEqual(readFileSync(path, "utf8").split("\n").filter(Boolean).sort(), ["a", "b", "c"]);
  },
);

test("appendUnderLock appends when nothing holds the lock", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-compact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.jsonl");
  appendUnderLock(path, "one\n");
  appendUnderLock(path, "two\n");
  assert.equal(readFileSync(path, "utf8"), "one\ntwo\n");
  assert.equal(existsSync(`${path}.lock`), false, "the lock is released");
});

test("a missing file compacts from nothing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-compact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.jsonl");
  assert.equal(
    compactUnderLock(path, (onDisk) => `${onDisk}fresh\n`),
    true,
  );
  assert.equal(readFileSync(path, "utf8"), "fresh\n");
});

// Unreadable-by-mode needs POSIX permissions and a user they bind, which root and Windows are not.
if (process.platform !== "win32" && process.getuid?.() !== 0) {
  test("a file that exists but cannot be read is left as it is, not rebuilt from nothing", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bjs-compact-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "state.jsonl");
    writeFileSync(path, "keep\n");
    // Removing the directory needs no permission on the file itself, so cleanup holds even if an assertion below fails.
    chmodSync(path, 0o000);
    assert.equal(
      compactUnderLock(path, (onDisk) => onDisk),
      false,
    );
    chmodSync(path, 0o600);
    assert.equal(readFileSync(path, "utf8"), "keep\n");
  });
}
