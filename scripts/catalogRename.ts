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
  decodeCatalog,
  encodeCatalog,
  CATALOG_FILE,
  type CatalogRow,
  type EncodedCatalog,
} from "../src/core/catalog.js";

export interface CatalogRename {
  source: string;
  token: string;
  name: string;
}

export interface CatalogRenameResult {
  rows: CatalogRow[];
  changed: Array<{ key: string; before: string; after: string }>;
  unchanged: string[];
}

/** Validate the untrusted JSON before it can rewrite the shipped catalog. */
export function parseCatalogRenames(value: unknown): CatalogRename[] {
  if (!Array.isArray(value)) throw new Error("rename input must be a JSON array");
  const renames: CatalogRename[] = [];
  const seen = new Set<string>();
  for (const [index, valueAtIndex] of value.entries()) {
    if (!valueAtIndex || typeof valueAtIndex !== "object") {
      throw new Error(`rename input row ${index + 1} must be an object`);
    }
    const row = valueAtIndex as Record<string, unknown>;
    if (typeof row.source !== "string" || !row.source.trim()) {
      throw new Error(`rename input row ${index + 1} has no source`);
    }
    if (typeof row.token !== "string" || !row.token.trim()) {
      throw new Error(`rename input row ${index + 1} has no token`);
    }
    if (typeof row.name !== "string") {
      throw new Error(`rename input row ${index + 1} has no string name`);
    }
    const rename = { source: row.source.trim(), token: row.token.trim(), name: row.name.trim() };
    const key = `${rename.source}:${rename.token}`;
    if (seen.has(key)) throw new Error(`rename input contains duplicate key ${key}`);
    seen.add(key);
    renames.push(rename);
  }
  return renames;
}

/** Apply name-only corrections, rejecting any key the shipped catalog does not contain. */
export function renameCatalogRows(rows: CatalogRow[], wanted: CatalogRename[]): CatalogRenameResult {
  const byKey = new Map(wanted.map((row) => [`${row.source}:${row.token}`, row.name]));
  const matched = new Set<string>();
  const changed: CatalogRenameResult["changed"] = [];
  const unchanged: string[] = [];
  const renamed = rows.map((row) => {
    const key = `${row.source}:${row.token}`;
    const next = byKey.get(key);
    if (next === undefined) return row;
    matched.add(key);
    // An empty name means "this board does not say who it is"; do not blank a
    // useful name already held.
    if (!next || next === row.name) {
      unchanged.push(key);
      return row;
    }
    changed.push({ key, before: row.name, after: next });
    return { ...row, name: next };
  });

  const missing = [...byKey.keys()].filter((key) => !matched.has(key));
  if (missing.length) {
    throw new Error(`rename input names ${missing.length} board(s) absent from the catalog: ${missing.join(", ")}`);
  }
  return { rows: renamed, changed, unchanged };
}

export function runCatalogRename(args = process.argv.slice(2)): number {
  const here = dirname(fileURLToPath(import.meta.url));
  const catalogPath = resolve(here, "../../data/catalog", CATALOG_FILE);
  const file = args.find((arg) => arg !== "--dry-run");
  const dryRun = args.includes("--dry-run");
  if (!file) {
    console.error("usage: catalogRename <names.json> [--dry-run]");
    return 2;
  }

  const decoded = decodeCatalog(JSON.parse(gunzipSync(readFileSync(catalogPath)).toString()) as EncodedCatalog);
  const wanted = parseCatalogRenames(JSON.parse(readFileSync(resolve(file), "utf8")) as unknown);
  const result = renameCatalogRows(decoded.rows, wanted);

  console.error(`shipped   ${decoded.rows.length} board(s)`);
  console.error(`offered   ${wanted.length} name(s)`);
  console.error(`renamed   ${result.changed.length}:`);
  for (const change of result.changed) {
    console.error(`  ${change.key.padEnd(19)} ${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)}`);
  }

  if (dryRun) {
    console.error("dry run — nothing written");
    return 0;
  }
  if (!result.changed.length) {
    console.error("nothing to do");
    return 0;
  }

  const encoded = encodeCatalog(result.rows, {
    version: decoded.version,
    generated_at: new Date().toISOString(),
    source_dataset: [decoded.source_dataset, `corrected names (${result.changed.length})`].filter(Boolean).join("; "),
  });
  writeFileSync(catalogPath, gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 9 }));
  console.error(`wrote ${catalogPath}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCatalogRename();
}
