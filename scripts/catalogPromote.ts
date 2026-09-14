#!/usr/bin/env node
/**
 * Promotes learned boards into the shipped catalog, without a full re-export.
 *
 * `catalog:export` rebuilds boards-v1.json.gz from the Hugging Face parquet and
 * the ats-scrapers lists. That is the right thing when the dataset moves, but
 * it is the wrong tool for adding the handful of boards a run discovered: it
 * needs the parquet and pyarrow, and it rewrites all 126k rows to add 77.
 *
 * This reads the shipped file, merges a contribution list through the same
 * mergeContributions and gateCatalog the export uses, and writes it back. The
 * result differs from the export in provenance only, and that provenance is
 * recorded in source_dataset so a later export does not silently drop it.
 *
 *   npm run catalog:promote -- test-runs/2026-08-26/catalog/contribution-running.json
 *   npm run catalog:promote -- <file> --dry-run
 */
import { gzipSync, gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeCatalog,
  encodeCatalog,
  gateCatalog,
  countCatalog,
  CATALOG_FILE,
  type CatalogRow,
  type EncodedCatalog,
} from "../src/core/catalog.js";
import { mergeContributions, type BoardContribution } from "../src/core/learnedBoards.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = resolve(here, "../../data/catalog", CATALOG_FILE);
const file = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!file) {
  console.error("usage: catalogPromote <contributions.json> [--dry-run]");
  process.exit(2);
}

const decoded = decodeCatalog(JSON.parse(gunzipSync(readFileSync(catalogPath)).toString()) as EncodedCatalog);
const before: CatalogRow[] = decoded.rows;
const contributions = JSON.parse(readFileSync(resolve(file), "utf8")) as BoardContribution[];

const merged = mergeContributions(before, contributions);
const added = merged.length - before.length;

// The same gate the export runs. A board that cannot address itself must not
// ship, and a contribution is exactly where a bad token comes from — the run
// that produced this list recovered tokens from truncated search results.
const gated = gateCatalog(merged, boardFromUrl);
const rejected = gated.rejected.filter(
  (r) => !before.some((b) => b.source === r.row.source && b.token === r.row.token),
);

console.error(`shipped     ${before.length} board(s)`);
console.error(`contributed ${contributions.length} offered, ${added} new`);
if (rejected.length) {
  console.error(`gate        rejected ${rejected.length} contributed row(s):`);
  for (const r of rejected) console.error(`  ${r.row.source}:${r.row.token} — ${r.reason.slice(0, 70)}`);
}
console.error(`result      ${gated.kept.length} board(s)`);

if (dryRun) {
  console.error("dry run — nothing written");
  process.exit(0);
}

const encoded = encodeCatalog(gated.kept, {
  version: decoded.version,
  generated_at: new Date().toISOString(),
  // Keep the original provenance and name this step, so the next full export
  // can see that promoted boards are not in the upstream dataset.
  source_dataset: [decoded.source_dataset, `promoted contributions (${added})`].filter(Boolean).join("; "),
});
writeFileSync(catalogPath, gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 9 }));
console.error(`wrote ${catalogPath}`);
for (const { source, boards } of countCatalog(gated.kept).slice(0, 6)) {
  console.error(`  ${source.padEnd(16)} ${boards}`);
}
