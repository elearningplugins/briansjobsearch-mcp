#!/usr/bin/env node
/**
 * Builds data/catalog/boards-v1.json.gz from the Hugging Face companies dataset.
 *
 * Offline, on demand, by a maintainer — never at request time. The shipped file
 * is the only thing the server reads, so an install needs no network, no
 * credentials, and no parquet reader. Refreshing the catalog is a release.
 *
 *   curl -L -o companies.parquet \
 *     "https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/companies/companies.parquet"
 *   BJS_PARQUET=./companies.parquet npm run catalog:export
 *
 * Parquet is read through python/pyarrow because that is what the dataset ships
 * for and adding a parquet reader to the runtime dependency tree to run a
 * maintainer script once a quarter is a bad trade.
 */
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { encodeCatalog, rowFromDataset, countCatalog, CATALOG_FILE } from "../src/core/catalog.js";
import { mergeContributions } from "../src/core/learnedBoards.js";
import type { BoardContribution } from "../src/core/learnedBoards.js";
import { boardFromUrl } from "../src/core/expandBoards.js";
import type { CatalogRow, DatasetRow } from "../src/core/catalog.js";

const DATASET = "Invicto69/Jobs-Dataset-bucket data/companies/companies.parquet";

function readParquet(path: string): DatasetRow[] {
  const python = process.env.BJS_PYTHON ?? "python3";
  const script = `
import json, sys
import pyarrow.parquet as pq
rows = pq.read_table(sys.argv[1], columns=["name","ats","slug","career_url","industry","country"]).to_pylist()
json.dump(rows, sys.stdout)
`;
  const res = spawnSync(python, ["-c", script, path], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(
      `could not read ${path} with ${python} + pyarrow.\n${res.stderr ?? ""}\n` +
        "Install pyarrow (pip install pyarrow) or point BJS_PYTHON at an interpreter that has it.",
    );
  }
  return JSON.parse(res.stdout) as DatasetRow[];
}

function main(): void {
  const parquet = resolve(process.argv[2] ?? process.env.BJS_PARQUET ?? "companies.parquet");
  if (!existsSync(parquet)) {
    console.error(`No parquet at ${parquet}. Pass a path, or set BJS_PARQUET.`);
    process.exit(1);
  }
  const raw = readParquet(parquet);

  const rows: CatalogRow[] = [];
  let dropped = 0;
  for (const entry of raw) {
    const row = rowFromDataset(entry, boardFromUrl);
    if (row) rows.push(row);
    else dropped++;
  }

  // Boards contributed by people running this tool. The dataset is a snapshot
  // and will never hear about a company it did not have on export day; this is
  // how a release carries what its users actually found.
  const mergeFlag = process.argv.indexOf("--merge");
  let contributed: BoardContribution[] = [];
  let withContributions = rows;
  if (mergeFlag >= 0 && process.argv[mergeFlag + 1]) {
    const file = resolve(process.argv[mergeFlag + 1]!);
    contributed = JSON.parse(readFileSync(file, "utf8")) as BoardContribution[];
    withContributions = mergeContributions(rows, contributed);
  }

  const encoded = encodeCatalog(withContributions, {
    version: "v1",
    generated_at: new Date().toISOString(),
    source_dataset: DATASET,
  });

  // Written relative to the working directory: this runs as `npm run
  // catalog:export` from the repo root, and the compiled script lives under
  // dist/, where a path relative to the module would land in the build output.
  const out = resolve("data", "catalog", CATALOG_FILE);
  mkdirSync(dirname(out), { recursive: true });
  const gz = gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 9 });
  writeFileSync(out, gz);

  const kept = encoded.rows.length;
  console.log(`read      ${raw.length} dataset rows`);
  console.log(`dropped   ${dropped} (no slug, or an ATS with no board fetcher)`);
  console.log(`deduped   ${withContributions.length - kept} repeat source:token`);
  if (contributed.length) console.log(`merged    ${withContributions.length - rows.length} contributed board(s) of ${contributed.length} offered`);
  console.log(`wrote     ${kept} boards → ${out} (${(gz.length / 1e6).toFixed(2)} MB gzipped)`);
  for (const { source, boards } of countCatalog(withContributions)) console.log(`  ${source.padEnd(16)} ${boards}`);
}

main();
