import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

/** A lock older than this was left by a process that died mid-compaction; compactions take milliseconds. */
const STALE_LOCK_MS = 60_000;

/** Takes the lock beside `path`, clearing one a crashed process left; null when a live compaction holds it. */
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

/** Rewrites a shared append-only file from what is on disk now, under a lock, replacing it atomically; false when another process is compacting. */
export function compactUnderLock(path: string, rebuild: (onDisk: string) => string): boolean {
  const lock = `${path}.lock`;
  const fd = takeLock(lock);
  if (fd === null) return false;
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    let onDisk = "";
    try {
      onDisk = readFileSync(path, "utf8");
    } catch {
      // No file yet: nothing another process wrote can be lost.
    }
    writeFileSync(temp, rebuild(onDisk), { mode: 0o600 });
    renameSync(temp, path);
    return true;
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Renamed into place, which is the normal case.
    }
    closeSync(fd);
    try {
      unlinkSync(lock);
    } catch {
      // Already cleared as stale by another process; nothing to release.
    }
  }
}
