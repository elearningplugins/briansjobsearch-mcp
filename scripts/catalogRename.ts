#!/usr/bin/env node
/** Renames shipped boards to the name each states, never their tokens: catalogRename <names.json> [--dry-run]. */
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
  /** Present only to replace the row's own, as "" does when the row named a different company than its board. */
  industry?: string;
  country?: string;
}

export interface CatalogRenameResult {
  rows: CatalogRow[];
  changed: Array<{ key: string; before: string; after: string; cleared?: true }>;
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
    for (const field of ["industry", "country"] as const) {
      if (row[field] !== undefined && typeof row[field] !== "string") {
        throw new Error(`rename input row ${index + 1} has a ${field} that is not a string`);
      }
    }
    const rename: CatalogRename = { source: row.source.trim(), token: row.token.trim(), name: row.name.trim() };
    if (typeof row.industry === "string") rename.industry = row.industry.trim();
    if (typeof row.country === "string") rename.country = row.country.trim();
    const key = `${rename.source}:${rename.token}`;
    if (seen.has(key)) throw new Error(`rename input contains duplicate key ${key}`);
    seen.add(key);
    renames.push(rename);
  }
  return renames;
}

/** Apply name-only corrections, rejecting any key the shipped catalog does not contain. */
export function renameCatalogRows(rows: CatalogRow[], wanted: CatalogRename[]): CatalogRenameResult {
  const byKey = new Map(wanted.map((row) => [`${row.source}:${row.token}`, row]));
  const matched = new Set<string>();
  const changed: CatalogRenameResult["changed"] = [];
  const unchanged: string[] = [];
  const renamed = rows.map((row) => {
    const key = `${row.source}:${row.token}`;
    const offer = byKey.get(key);
    if (offer === undefined) return row;
    matched.add(key);
    const next: CatalogRow = {
      ...row,
      // An empty name means "this board does not say who it is"; do not blank a useful name already held.
      name: offer.name || row.name,
      industry: offer.industry ?? row.industry,
      country: offer.country ?? row.country,
    };
    if (next.name === row.name && next.industry === row.industry && next.country === row.country) {
      unchanged.push(key);
      return row;
    }
    const cleared = (!next.industry && Boolean(row.industry)) || (!next.country && Boolean(row.country));
    changed.push({ key, before: row.name, after: next.name, ...(cleared ? { cleared: true as const } : {}) });
    return next;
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
    const note = change.cleared ? "  (industry and country cleared)" : "";
    console.error(
      `  ${change.key.padEnd(19)} ${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)}${note}`,
    );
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
