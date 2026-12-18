import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tempDir } from "./helpers/tempDir.js";
import { ReportPathError, writeReport } from "../src/core/reportPath.js";

const POSIX = process.platform !== "win32";

/** Runs `fn` with the report environment set as given, restoring it afterwards. */
function withEnv<T>(env: { dir?: string; arbitrary?: string }, fn: () => T): T {
  const prevDir = process.env.BJS_REPORT_DIR;
  const prevArb = process.env.BJS_REPORT_ALLOW_ARBITRARY;
  if (env.dir === undefined) delete process.env.BJS_REPORT_DIR;
  else process.env.BJS_REPORT_DIR = env.dir;
  if (env.arbitrary === undefined) delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
  else process.env.BJS_REPORT_ALLOW_ARBITRARY = env.arbitrary;
  try {
    return fn();
  } finally {
    if (prevDir === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prevDir;
    if (prevArb === undefined) delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
    else process.env.BJS_REPORT_ALLOW_ARBITRARY = prevArb;
  }
}

test("a default report lands under the report directory, readable only by its owner", () => {
  const dir = realpathSync.native(tempDir("bjs-report-"));
  const path = withEnv({ dir }, () => writeReport(undefined, "QA jobs", "<html>1</html>"));
  assert.ok(path.startsWith(dir));
  assert.match(path, /bjs-qa-jobs-.*\.html$/);
  assert.equal(readFileSync(path, "utf8"), "<html>1</html>");
  if (POSIX) assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("two reports with the same title in the same second get different files", () => {
  const dir = realpathSync.native(tempDir("bjs-report-"));
  const [a, b] = withEnv({ dir }, () => [writeReport(undefined, "QA", "<a>"), writeReport(undefined, "QA", "<b>")]);
  assert.notEqual(a, b);
  assert.equal(readFileSync(a, "utf8"), "<a>");
  assert.equal(readFileSync(b, "utf8"), "<b>");
});

test("a report directory that does not exist yet is created, privately", () => {
  const dir = join(realpathSync.native(tempDir("bjs-report-")), "new", "reports");
  const path = withEnv({ dir }, () => writeReport(undefined, "QA", "<html>"));
  assert.ok(path.startsWith(dir));
  if (POSIX) assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test("an empty title still names the file", () => {
  const dir = realpathSync.native(tempDir("bjs-report-"));
  assert.match(
    withEnv({ dir }, () => writeReport(undefined, "!!!", "<html>")),
    /bjs-jobs-/,
  );
});

test("a relative path under the report directory is allowed", () => {
  const dir = realpathSync.native(tempDir("bjs-report-"));
  const path = withEnv({ dir }, () => writeReport("nested/out.html", undefined, "<html>"));
  assert.equal(path, join(dir, "nested", "out.html"));
});

test("traversal out of the report directory is refused", () => {
  const dir = tempDir("bjs-report-");
  assert.throws(() => withEnv({ dir }, () => writeReport("../../../tmp/evil.html", undefined, "x")), ReportPathError);
});

test("an existing file is never overwritten", () => {
  const dir = realpathSync.native(tempDir("bjs-report-"));
  writeFileSync(join(dir, "keep.html"), "original");
  assert.throws(() => withEnv({ dir }, () => writeReport("keep.html", undefined, "replacement")), ReportPathError);
  assert.equal(readFileSync(join(dir, "keep.html"), "utf8"), "original");
});

test("a symlink at the target is refused and its target is untouched", () => {
  const dir = tempDir("bjs-report-");
  const outside = tempDir("bjs-out-");
  const target = join(outside, "evil.html");
  writeFileSync(target, "outside");
  symlinkSync(target, join(dir, "escape.html"));
  assert.throws(() => withEnv({ dir }, () => writeReport("escape.html", undefined, "x")), ReportPathError);
  assert.equal(readFileSync(target, "utf8"), "outside");
});

test("a linked parent directory is refused and nothing is written outside", () => {
  const dir = tempDir("bjs-report-");
  const outside = tempDir("bjs-out-");
  symlinkSync(outside, join(dir, "linked"));
  assert.throws(() => withEnv({ dir }, () => writeReport("linked/new.html", undefined, "x")), ReportPathError);
  assert.equal(existsSync(join(outside, "new.html")), false);
});

test("a dangling symlink at the target is refused rather than followed", () => {
  const dir = tempDir("bjs-report-");
  const outside = tempDir("bjs-out-");
  symlinkSync(join(outside, "created.html"), join(dir, "dangling.html"));
  assert.throws(() => withEnv({ dir }, () => writeReport("dangling.html", undefined, "x")), ReportPathError);
  assert.equal(existsSync(join(outside, "created.html")), false);
});

test("only .html files are written", () => {
  const dir = tempDir("bjs-report-");
  for (const name of ["out.sh", "out.html.exe", "out", ".bashrc"]) {
    assert.throws(() => withEnv({ dir }, () => writeReport(name, undefined, "x")), ReportPathError, name);
  }
});

test("arbitrary paths are written when opted in, still exclusively and still as .html", () => {
  const dir = realpathSync.native(tempDir("bjs-arb-"));
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    const path = withEnv({ arbitrary: "1" }, () => writeReport("subdir/report.html", undefined, "<html>"));
    assert.equal(path, join(dir, "subdir", "report.html"));
    assert.throws(
      () => withEnv({ arbitrary: "1" }, () => writeReport("subdir/report.html", undefined, "x")),
      ReportPathError,
    );
    assert.throws(
      () => withEnv({ arbitrary: "1" }, () => writeReport("subdir/report.txt", undefined, "x")),
      ReportPathError,
    );
  } finally {
    process.chdir(prevCwd);
  }
});

test("the configured report directory may itself be a link", () => {
  const real = realpathSync.native(tempDir("bjs-real-"));
  const holder = tempDir("bjs-holder-");
  const link = join(holder, "reports");
  symlinkSync(real, link);
  const path = withEnv({ dir: link }, () => writeReport(undefined, "QA", "<html>"));
  assert.ok(path.startsWith(real), "the configured root may itself be a link; only what lies beneath it may not");
});
