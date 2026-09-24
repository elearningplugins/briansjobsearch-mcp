import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { CATALOG_FILE, decodeCatalog, encodeCatalog, mergeAttribution } from "../src/core/catalog.js";
import type { EncodedCatalog } from "../src/core/catalog.js";
import { CATALOG_CHANGE_MARKER } from "../src/core/catalogReport.js";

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

test("attribution keeps every entry already recorded and adds each new one once", () => {
  assert.equal(
    mergeAttribution("a; promoted contributions (77); b", ["a", "c", "c"]),
    "a; promoted contributions (77); b; c",
  );
  assert.equal(mergeAttribution(undefined, ["a", ""]), "a");
  assert.equal(mergeAttribution("x; x", []), "x; x", "an entry recorded twice was two steps, and stays twice");
});

test("a refresh keeps the shipped attribution, names registry boards, and writes its pull request", () => {
  const cwd = mkdtempSync(join(tmpdir(), "bjs-catalog-refresh-"));
  const catalogDir = join(cwd, "data", "catalog");
  mkdirSync(catalogDir, { recursive: true });
  const previous =
    "Invicto69/Jobs-Dataset-bucket data/companies/companies.parquet; colophon-group/jobseek boards.csv (MIT); " +
    "promoted contributions (77); corrected names (23)";
  writeFileSync(
    join(catalogDir, CATALOG_FILE),
    gzipSync(
      Buffer.from(
        JSON.stringify(
          encodeCatalog(
            [
              { source: "ashby", token: "second-nature", name: "Second Nature", industry: "", country: "" },
              // Shipped by an earlier refresh under the registry's slug.
              { source: "workable", token: "in-space", name: "bae-systems", industry: "", country: "" },
            ],
            { version: "v1", generated_at: "2026-09-04T00:00:00.000Z", source_dataset: previous },
          ),
        ),
      ),
    ),
  );
  const boards = join(cwd, "boards.csv");
  writeFileSync(
    boards,
    [
      "company_slug,board_slug,board_url",
      "bae-systems,bae-systems-in-space,https://apply.workable.com/in-space/",
      "ge-vernova,ge-vernova-careers,https://gevernova.wd5.myworkdayjobs.com/Vernova_ExternalSite",
      "jobgether,jobgether-lever,https://jobs.lever.co/jobgether",
    ].join("\n"),
  );
  const companies = join(cwd, "companies.csv");
  writeFileSync(companies, "slug,name\nbae-systems,BAE Systems\nge-vernova,GE Vernova\njobgether,Jobgether\n");

  const result = spawnSync(
    process.execPath,
    [
      resolve("dist/scripts/catalogExport.js"),
      "--strict-imports",
      "--boards-csv",
      boards,
      "--companies-csv",
      companies,
      "--report",
      "report.md",
      "--report-title",
      "title.txt",
    ],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);

  const written = decodeCatalog(
    JSON.parse(gunzipSync(readFileSync(join(catalogDir, CATALOG_FILE))).toString("utf8")) as EncodedCatalog,
  );
  assert.ok(
    written.source_dataset?.startsWith(previous + "; "),
    `every earlier entry survives, in order: ${written.source_dataset}`,
  );
  assert.deepEqual(
    written.rows.map((r) => `${r.source}:${r.token} ${r.name}`),
    [
      "ashby:second-nature Second Nature",
      "workable:in-space BAE Systems",
      "workday:gevernova.wd5/Vernova_ExternalSite GE Vernova",
    ],
    "the slug-named row is corrected, the new board is named, and the excluded board stays out",
  );

  assert.equal(readFileSync(join(cwd, "title.txt"), "utf8"), "Boards: refresh adds 1, renames 1\n");
  const body = readFileSync(join(cwd, "report.md"), "utf8");
  assert.ok(body.startsWith(CATALOG_CHANGE_MARKER));
  assert.match(body, /bae-systems → BAE Systems/);
  assert.match(body, /\*\*Excluded:\*\* 1 board/);
  assert.match(body, /keeps all 4 earlier entries; adds/);
  assert.match(body, /Renamed rows \(1\):\*\*\n {5}- `workable:in-space` — BAE Systems/, "the rename is name-checked");

  // Run again with one more registry, which lists nothing new. A run that
  // changes no row leaves the file alone, so its report must not claim the
  // attribution the new registry would have added.
  const extra = join(cwd, "extra.csv");
  writeFileSync(extra, "company_slug,board_url\n");
  const again = spawnSync(
    process.execPath,
    [
      resolve("dist/scripts/catalogExport.js"),
      "--boards-csv",
      boards,
      "--boards-csv",
      extra,
      "--companies-csv",
      companies,
      "--report",
      "again.md",
    ],
    { cwd, encoding: "utf8" },
  );
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /unchanged 3 boards/);
  const quiet = readFileSync(join(cwd, "again.md"), "utf8");
  assert.match(quiet, /No changes/);
  assert.equal(quiet.includes("Attribution"), false, "nothing was written, so nothing was credited");
});
