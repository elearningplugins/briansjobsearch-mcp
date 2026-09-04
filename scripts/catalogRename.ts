#!/usr/bin/env node
/**
 * Corrects the display name on boards already in the shipped catalog.
 *
 * catalogPromote only adds; mergeContributions skips a source:token the
 * catalog already has, so it cannot fix a row that shipped under the wrong
 * company. That gap is how a board can keep a name it was never entitled to
 * once it has shipped once.
 *
 * The name a board is entitled to is the one the board states about itself.
 * Pass a JSON array of {source, token, name} — the same shape a contribution
 * file has — and every matching row takes that name. Tokens are never changed:
 * a wrong token is a different board, and belongs in the gate, not here.
 *
 *   npm run catalog:rename -- data/contributions/2026-09-04-issue-87.json
 *   npm run catalog:rename -- <file> --dry-run
 */
import { gzipSync, gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeCatalog, encodeCatalog, CATALOG_FILE,
  type CatalogRow, type EncodedCatalog,
} from "../src/core/catalog.js";

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = resolve(here, "../../data/catalog", CATALOG_FILE);
const file = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!file) {
  console.error("usage: catalogRename <names.json> [--dry-run]");
  process.exit(2);
}

const decoded = decodeCatalog(JSON.parse(gunzipSync(readFileSync(catalogPath)).toString()) as EncodedCatalog);
const wanted = JSON.parse(readFileSync(resolve(file), "utf8")) as CatalogRow[];
const byKey = new Map(wanted.map((r) => [`${r.source}:${r.token}`, r.name ?? ""]));

const changed: string[] = [];
for (const row of decoded.rows) {
  const next = byKey.get(`${row.source}:${row.token}`);
  // An empty name in the file means "this board does not say who it is", which
  // is a fact worth recording and not a licence to blank a name already held.
  if (next === undefined || !next || next === row.name) continue;
  changed.push(`  ${row.source}:${row.token.padEnd(14)} ${JSON.stringify(row.name)} -> ${JSON.stringify(next)}`);
  row.name = next;
}

console.error(`shipped   ${decoded.rows.length} board(s)`);
console.error(`offered   ${wanted.length} name(s)`);
console.error(`renamed   ${changed.length}:`);
for (const line of changed) console.error(line);

if (dryRun) { console.error("dry run — nothing written"); process.exit(0); }
if (!changed.length) { console.error("nothing to do"); process.exit(0); }

const encoded = encodeCatalog(decoded.rows, {
  version: decoded.version,
  generated_at: new Date().toISOString(),
  source_dataset: [decoded.source_dataset, `corrected names (${changed.length})`].filter(Boolean).join("; "),
});
writeFileSync(catalogPath, gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 9 }));
console.error(`wrote ${catalogPath}`);
