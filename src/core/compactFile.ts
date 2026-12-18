import {
  appendFileSync,
  closeSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { log } from "../log.js";

/** A lock older than this was left by a process that died mid-compaction; compactions take milliseconds. */
const STALE_LOCK_MS = 60_000;

/** How long an append waits for the lock before queuing its line instead; short, because the wait blocks this process. */
const APPEND_WAIT_MS = 100;

/** How often queued lines retry for the lock. */
const RETRY_MS = 50;

/** How long the exit handler waits for the lock to deliver lines still queued. */
const EXIT_WAIT_MS = 1_000;

/** A lock this process holds: the descriptor, and the token written into the file so a release or a rename can tell it is still ours. */
interface Held {
  fd: number;
  token: string;
}

/** Moves a lock judged stale out of the way, putting it back if it turns out to be a live holder's that replaced the stale one in between. */
function clearStale(lock: string): void {
  const aside = `${lock}.${process.pid}.${randomBytes(4).toString("hex")}.stale`;
  try {
    renameSync(lock, aside);
  } catch {
    // Gone already, or another process moved it first.
    return;
  }
  try {
    if (Date.now() - statSync(aside).mtimeMs < STALE_LOCK_MS) {
      try {
        // A fresh holder's lock: restored unless a new one has already been taken in its place.
        linkSync(aside, lock);
      } catch {
        // A new holder has the lock now; the moved file is no longer anyone's.
      }
    }
  } finally {
    try {
      unlinkSync(aside);
    } catch {
      // Nothing left to remove.
    }
  }
}

/** Takes the lock beside a file, clearing one a crashed process left; null when a live holder has it. */
function takeLock(lock: string): Held | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      const token = `${process.pid}.${randomBytes(8).toString("hex")}`;
      writeSync(fd, token);
      return { fd, token };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return null;
      } catch {
        // Released between the open and the stat: try again.
        continue;
      }
      clearStale(lock);
    }
  }
  return null;
}

/** True while the lock file is still the one this holder wrote. */
function ownsLock(lock: string, held: Held): boolean {
  try {
    return readFileSync(lock, "utf8") === held.token;
  } catch {
    return false;
  }
}

/** Closes the lock and removes it only if it is still ours, so a holder whose lock was cleared as stale never removes the next holder's. */
function releaseLock(lock: string, held: Held): void {
  closeSync(held.fd);
  if (!ownsLock(lock, held)) return;
  try {
    unlinkSync(lock);
  } catch {
    // Already gone.
  }
}

/** Blocks for a few milliseconds without spinning; the stores write synchronously, so the wait must be synchronous too. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Takes the lock, waiting up to `waitMs` for a live holder to finish. */
function waitForLock(lock: string, waitMs: number): Held | null {
  const deadline = Date.now() + waitMs;
  let held = takeLock(lock);
  while (held === null && Date.now() < deadline) {
    pause(5);
    held = takeLock(lock);
  }
  return held;
}

/** Lines waiting for the lock, per file, in the order they were appended. */
const pending = new Map<string, string[]>();
let retryTimer: NodeJS.Timeout | undefined;
let exitHookInstalled = false;

/** Writes a file's queued lines if the lock can be had within `waitMs`; true when nothing is left queued for it. */
function flush(path: string, waitMs: number): boolean {
  const lines = pending.get(path);
  if (!lines?.length) return true;
  const lock = `${path}.lock`;
  const held = waitForLock(lock, waitMs);
  if (!held) return false;
  try {
    appendFileSync(path, lines.join(""), { mode: 0o600 });
    pending.delete(path);
    return true;
  } finally {
    releaseLock(lock, held);
  }
}

function scheduleRetry(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    for (const path of [...pending.keys()]) {
      try {
        flush(path, 0);
      } catch (error) {
        log.warn("queued state append failed", { path, error: String(error) });
        pending.delete(path);
      }
    }
    if (pending.size) scheduleRetry();
  }, RETRY_MS);
  // Never a reason on its own to keep the process alive; the exit hook delivers what is left.
  retryTimer.unref?.();
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on("exit", () => {
      for (const path of [...pending.keys()]) {
        if (!flush(path, EXIT_WAIT_MS)) {
          log.warn("state lines could not be saved: another process held the file's lock past exit", { path });
        }
      }
    });
  }
}

/** Appends to a shared file only while holding the compaction lock, so the line can never land between a compactor's read and its rename; returns false when the line was queued to be written once the lock is free. */
export function appendUnderLock(path: string, text: string): boolean {
  const queued = pending.get(path);
  // Behind lines already waiting, so this process's lines reach the file in the order it wrote them.
  if (queued) {
    queued.push(text);
    scheduleRetry();
    return false;
  }
  const lock = `${path}.lock`;
  const held = waitForLock(lock, APPEND_WAIT_MS);
  if (!held) {
    pending.set(path, [text]);
    scheduleRetry();
    return false;
  }
  try {
    appendFileSync(path, text, { mode: 0o600 });
    return true;
  } finally {
    releaseLock(lock, held);
  }
}

/** Resolves once every queued line has been written; for tests and for a caller about to exit. */
export async function whenAppendsSettled(): Promise<void> {
  while (pending.size) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
}

export interface CompactHooks {
  /** Runs after the rebuilt file is written and before it replaces the original. Only for tests. */
  beforeRename?: () => void;
}

/** Rewrites a shared append-only file from what is on disk now, under the lock every writer takes, replacing it atomically; false when another process holds the lock, took it over, or the file could not be read. */
export function compactUnderLock(path: string, rebuild: (onDisk: string) => string, hooks: CompactHooks = {}): boolean {
  const lock = `${path}.lock`;
  const held = takeLock(lock);
  if (held === null) return false;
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
    // A lock taken over as stale while this ran means a writer may have appended since the read, so the rebuild is no longer safe to install.
    if (!ownsLock(lock, held)) return false;
    renameSync(temp, path);
    return true;
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Renamed into place, which is the normal case.
    }
    releaseLock(lock, held);
  }
}

/** Runs `fn` holding the file's shared lock, waiting up to `waitMs` for it; returns undefined without running `fn` when the lock could not be had. */
export function withFileLock<T>(path: string, waitMs: number, fn: () => T): T | undefined {
  const lock = `${path}.lock`;
  const held = waitForLock(lock, waitMs);
  if (held === null) return undefined;
  try {
    return fn();
  } finally {
    releaseLock(lock, held);
  }
}
