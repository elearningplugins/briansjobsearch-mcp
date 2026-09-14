import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { CATALOG_FILE, encodeCatalog } from "../src/core/catalog.js";

test("catalog export refreshes a release-sized shipped catalog when parquet is absent", () => {
  const cwd = mkdtempSync(join(tmpdir(), "bjs-catalog-export-"));
  const catalogDir = join(cwd, "data", "catalog");
  mkdirSync(catalogDir, { recursive: true });
  const rows = Array.from({ length: 130_000 }, (_, index) => ({
    source: "ashby" as const,
    token: `company-${index}`,
    name: `Company ${index}`,
    industry: "",
    country: "",
  }));
  const catalog = gzipSync(
    Buffer.from(
      JSON.stringify(
        encodeCatalog(rows, {
          version: "v1",
          generated_at: "2026-01-01T00:00:00.000Z",
          source_dataset: "fixture",
        }),
      ),
    ),
    { level: 9 },
  );
  const catalogPath = join(catalogDir, CATALOG_FILE);
  writeFileSync(catalogPath, catalog);

  const result = spawnSync(process.execPath, [resolve("dist/scripts/catalogExport.js")], { cwd, encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /using the shipped catalog as the refresh baseline/i);
  assert.match(result.stdout, /unchanged 130000 boards/);
  assert.deepEqual(readFileSync(catalogPath), catalog);

  const failed = spawnSync(
    process.execPath,
    [resolve("dist/scripts/catalogExport.js"), "--strict-imports", "--boards-csv", join(cwd, "missing.csv")],
    { cwd, encoding: "utf8" },
  );
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /ENOENT/);
});
