import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export class ReportPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportPathError";
  }
}

/** Where reports go: BJS_REPORT_DIR, or a folder of this app's own inside the system temp directory. */
function reportRoot(): string {
  return process.env.BJS_REPORT_DIR?.trim() || join(tmpdir(), "briansjobsearch-reports");
}

function allowArbitraryPaths(): boolean {
  const v = (process.env.BJS_REPORT_ALLOW_ARBITRARY ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function slugify(title: string | undefined): string {
  return (
    (title ?? "jobs")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60)
      .replace(/-$/, "") || "jobs"
  );
}

/** A path segment with nothing a shell, a drive letter or a parent reference could use; no leading dot. */
const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9 _.-]{0,127}$/;
/** A file name that is plainly an HTML page, so the opener hands it to a browser and nothing else. */
const HTML_NAME = /^[A-Za-z0-9_][A-Za-z0-9 _.-]{0,122}\.html$/i;

/** O_NOFOLLOW where the platform has it, so the final open never follows a link even if one appears after the checks. */
const NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** True when anything, a dangling link included, already occupies the path. */
function existsAsAnything(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Creates the report root if needed, owner-only, and returns its real path; the root itself may be a link, nothing beneath it may. */
function prepareRoot(root: string): string {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const real = realpathSync.native(root);
  const stat = lstatSync(real);
  if (!stat.isDirectory()) throw new ReportPathError("The report directory is not a directory");
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new ReportPathError(
      "The report directory belongs to another user; set BJS_REPORT_DIR to a folder of your own",
    );
  }
  return real;
}

/** Splits a caller's relative path into checked segments, refusing parent references, links-to-be and non-HTML names. */
function segmentsOf(path: string): string[] {
  const parts = path.split(/[/\\]+/).filter((part) => part && part !== ".");
  if (!parts.length) throw new ReportPathError("The report path names no file");
  if (parts.includes("..")) throw new ReportPathError("Report path must stay under the configured report directory");
  const name = parts[parts.length - 1];
  if (!HTML_NAME.test(name))
    throw new ReportPathError(`The report file must be a plain name ending in .html, got ${name}`);
  for (const part of parts.slice(0, -1)) {
    if (!SAFE_SEGMENT.test(part)) throw new ReportPathError(`Unsupported folder name in report path: ${part}`);
  }
  return parts;
}

/** Walks down from `root`, creating missing folders owner-only and refusing any that is a link or not a folder. */
function descend(root: string, folders: string[]): string {
  let current = root;
  for (const folder of folders) {
    current = join(current, folder);
    try {
      mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ReportPathError("Report path escapes the report directory via a link or a non-folder");
    }
  }
  return current;
}

/** Creates `file` exclusively, owner-only, and writes `html`; an existing file or link of that name is never touched. */
function createExclusive(file: string, html: string): void {
  // Windows has no O_NOFOLLOW, and an exclusive create there follows a dangling link planted at the target, so anything already at the path is refused first.
  if (!NOFOLLOW && existsAsAnything(file)) {
    throw new ReportPathError(`A file already exists at ${file}; reports never overwrite, so choose another path`);
  }
  let fd: number;
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ELOOP") {
      throw new ReportPathError(`A file already exists at ${file}; reports never overwrite, so choose another path`);
    }
    throw error;
  }
  try {
    writeSync(fd, html);
  } finally {
    closeSync(fd);
  }
}

/** Writes a CSV of boards a sweep skipped in a new timestamped file, in the folder of a report already written there or else the report root, and returns its path. */
export function writeSkippedBoardsCsv(csv: string, besideReport?: string): string {
  const root = besideReport ? dirname(besideReport) : prepareRoot(reportRoot());
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  for (let attempt = 0; ; attempt++) {
    const file = join(root, `bjs-skipped-boards-${stamp}-${randomBytes(4).toString("hex")}.csv`);
    try {
      createExclusive(file, csv);
      return file;
    } catch (error) {
      if (!(error instanceof ReportPathError) || attempt >= 4) throw error;
    }
  }
}

/** Writes a report under the report root by default, or anywhere when BJS_REPORT_ALLOW_ARBITRARY is set, and returns its path. */
export function writeReport(path: string | undefined, title: string | undefined, html: string): string {
  if (path && allowArbitraryPaths()) {
    const absolute = resolve(process.cwd(), path);
    const name = absolute.split(/[/\\]/).pop() ?? "";
    if (!HTML_NAME.test(name))
      throw new ReportPathError(`The report file must be a plain name ending in .html, got ${name}`);
    mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
    createExclusive(absolute, html);
    return absolute;
  }

  const root = prepareRoot(reportRoot());
  if (!path) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    // A random suffix as well as the time: two reports with one title in one second used to share a file.
    for (let attempt = 0; ; attempt++) {
      const file = join(root, `bjs-${slugify(title)}-${stamp}-${randomBytes(4).toString("hex")}.html`);
      try {
        createExclusive(file, html);
        return file;
      } catch (error) {
        if (!(error instanceof ReportPathError) || attempt >= 4) throw error;
      }
    }
  }

  const parts = segmentsOf(path);
  const folder = descend(root, parts.slice(0, -1));
  const file = join(folder, parts[parts.length - 1]);
  createExclusive(file, html);
  // Checked once more after creation: a folder swapped for a link between the walk and the open would show here.
  if (realpathSync.native(dirname(file)) !== folder) {
    unlinkSync(file);
    throw new ReportPathError("Report path escapes the report directory via symlink");
  }
  return file;
}
