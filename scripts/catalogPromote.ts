#!/usr/bin/env node
/** Promotes contributed boards into the shipped catalog through the export's own merge and gate, without a full re-export: <file> [--dry-run] [--credit <source>]... */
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
  mergeAttribution,
  type CatalogRow,
  type EncodedCatalog,
} from "../src/core/catalog.js";
import { mergeContributions, type BoardContribution } from "../src/core/learnedBoards.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = resolve(here, "../../data/catalog", CATALOG_FILE);
const file = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
// Repeatable: each names a source the contribution was read from, so a later export can credit it and skip what was already read.
const credits = process.argv.flatMap((arg, i) =>
  arg === "--credit" && process.argv[i + 1] ? [process.argv[i + 1]!] : [],
);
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
  source_dataset: mergeAttribution(decoded.source_dataset, [`promoted contributions (${added})`, ...credits]),
});
writeFileSync(catalogPath, gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 9 }));
console.error(`wrote ${catalogPath}`);
for (const { source, boards } of countCatalog(gated.kept).slice(0, 6)) {
  console.error(`  ${source.padEnd(16)} ${boards}`);
}
