import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";

/** A lock older than this was left by a process that died mid-compaction; compactions take milliseconds. */
const STALE_LOCK_MS = 60_000;

/** How long an append waits for a compaction to finish before writing anyway. */
const APPEND_WAIT_MS = 2_000;

/** Takes the lock beside `path`, clearing one a crashed process left; null when a live holder has it. */
function takeLock(lock: string): number | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return openSync(lock, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return null;
        unlinkSync(lock);
      } catch {
        // Gone already, or not ours to remove: try once more, then give up.
      }
    }
  }
  return null;
}

function releaseLock(lock: string, fd: number): void {
  closeSync(fd);
  try {
    unlinkSync(lock);
  } catch {
    // Already cleared as stale by another process; nothing to release.
  }
}

/** Blocks for a few milliseconds without spinning; the stores write synchronously, so the wait must be synchronous too. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Appends to a shared file under the compaction lock, so the line cannot land between a compactor's read and its rename and be lost. */
export function appendUnderLock(path: string, text: string): void {
  const lock = `${path}.lock`;
  const deadline = Date.now() + APPEND_WAIT_MS;
  let fd = takeLock(lock);
  while (fd === null && Date.now() < deadline) {
    pause(5);
    fd = takeLock(lock);
  }
  try {
    // A holder past the wait is stuck rather than compacting; losing this process's line to it would be worse than the race.
    appendFileSync(path, text, { mode: 0o600 });
  } finally {
    if (fd !== null) releaseLock(lock, fd);
  }
}

export interface CompactHooks {
  /** Runs after the rebuilt file is written and before it replaces the original. Only for tests. */
  beforeRename?: () => void;
}

/** Rewrites a shared append-only file from what is on disk now, under the lock every writer takes, replacing it atomically; false when another process holds the lock or the file could not be read. */
export function compactUnderLock(path: string, rebuild: (onDisk: string) => string, hooks: CompactHooks = {}): boolean {
  const lock = `${path}.lock`;
  const fd = takeLock(lock);
  if (fd === null) return false;
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    let onDisk = "";
    try {
      onDisk = readFileSync(path, "utf8");
    } catch (error) {
      // Only absence means empty; a file that exists but could not be read would be replaced by a rebuild from nothing.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    writeFileSync(temp, rebuild(onDisk), { mode: 0o600 });
    hooks.beforeRename?.();
    renameSync(temp, path);
    return true;
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Renamed into place, which is the normal case.
    }
    releaseLock(lock, fd);
  }
}
