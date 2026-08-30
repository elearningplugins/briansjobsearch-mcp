import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ReportPathError, resolveReportPath } from "../src/core/reportPath.js";

test("defaults under report directory", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bjs-report-")));
  const prev = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = dir;
  try {
    const path = resolveReportPath(undefined, "QA jobs");
    assert.ok(path.startsWith(dir) || path.startsWith("/private" + dir));
    assert.match(path, /bjs-qa-jobs-.*\.html$/);
  } finally {
    if (prev === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prev;
  }
});

test("rejects traversal from report root", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-report-"));
  const prev = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = dir;
  delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
  try {
    assert.throws(() => resolveReportPath("../../../etc/passwd", undefined), ReportPathError);
  } finally {
    if (prev === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prev;
  }
});

test("rejects symlink escape from report root", () => {
  const dir = mkdtempSync(join(tmpdir(), "bjs-report-"));
  const outside = mkdtempSync(join(tmpdir(), "bjs-out-"));
  const target = join(outside, "evil.html");
  writeFileSync(target, "<html></html>");
  symlinkSync(target, join(dir, "escape.html"));
  const prev = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = dir;
  delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
  try {
    assert.throws(() => resolveReportPath("escape.html", undefined), ReportPathError);
  } finally {
    if (prev === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prev;
  }
});

test("allows a relative path under the report root", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bjs-report-")));
  const prev = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = dir;
  delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
  try {
    const path = resolveReportPath("nested/out.html", undefined);
    assert.ok(path.includes("nested"));
    assert.ok(path.endsWith("out.html"));
    assert.ok(path.startsWith(dir) || path.startsWith("/private" + dir));
  } finally {
    if (prev === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prev;
  }
});

test("slugifies empty titles to jobs", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bjs-report-")));
  const prev = process.env.BJS_REPORT_DIR;
  process.env.BJS_REPORT_DIR = dir;
  try {
    const path = resolveReportPath(undefined, "!!!");
    assert.match(path, /bjs-jobs-/);
  } finally {
    if (prev === undefined) delete process.env.BJS_REPORT_DIR;
    else process.env.BJS_REPORT_DIR = prev;
  }
});

test("allows arbitrary paths when opted in", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bjs-arb-")));
  const prevAllow = process.env.BJS_REPORT_ALLOW_ARBITRARY;
  const prevCwd = process.cwd();
  process.env.BJS_REPORT_ALLOW_ARBITRARY = "1";
  try {
    process.chdir(dir);
    const path = resolveReportPath("subdir/report.html", undefined);
    assert.equal(path, join(dir, "subdir/report.html"));
  } finally {
    process.chdir(prevCwd);
    if (prevAllow === undefined) delete process.env.BJS_REPORT_ALLOW_ARBITRARY;
    else process.env.BJS_REPORT_ALLOW_ARBITRARY = prevAllow;
  }
});
