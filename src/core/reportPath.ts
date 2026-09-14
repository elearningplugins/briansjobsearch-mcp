import { mkdirSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export class ReportPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportPathError";
  }
}

function reportRoot(): string {
  return process.env.BJS_REPORT_DIR?.trim() || tmpdir();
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
      .replace(/^-|-$/g, "") || "jobs"
  );
}

function ensureUnderRoot(candidate: string, root: string): string {
  const resolvedRoot = realpathSync.native(root);
  mkdirSync(resolvedRoot, { recursive: true });
  const resolved = resolve(resolvedRoot, candidate);
  const prefix = resolvedRoot.endsWith("/") ? resolvedRoot : `${resolvedRoot}/`;
  if (resolved !== resolvedRoot && !resolved.startsWith(prefix)) {
    throw new ReportPathError("Report path must stay under the configured report directory");
  }
  if (existsSync(resolved)) {
    const real = realpathSync.native(resolved);
    if (real !== resolvedRoot && !real.startsWith(prefix)) {
      throw new ReportPathError("Report path escapes the report directory via symlink");
    }
  }
  return resolved;
}

/**
 * Resolves where render_report writes its HTML file.
 *
 * Default: timestamped file under BJS_REPORT_DIR or the system temp directory.
 * Custom paths must stay under that root unless BJS_REPORT_ALLOW_ARBITRARY is set.
 */
export function resolveReportPath(path: string | undefined, title: string | undefined): string {
  if (path && allowArbitraryPaths()) {
    const absolute = isAbsolute(path) ? path : join(process.cwd(), path);
    mkdirSync(dirname(absolute), { recursive: true });
    return absolute;
  }

  const root = reportRoot();
  if (!path) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    return ensureUnderRoot(`bjs-${slugify(title)}-${stamp}.html`, root);
  }

  const relative = path.replace(/^[/\\]+/, "");
  return ensureUnderRoot(relative, root);
}
