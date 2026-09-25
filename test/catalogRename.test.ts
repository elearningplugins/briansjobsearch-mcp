import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { shippedCatalog } from "../src/core/catalog.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { parseCatalogRenames, renameCatalogRows } from "../scripts/catalogRename.js";

const row = (token: string, name: string): CatalogRow => ({
  source: "zoho",
  token,
  name,
  industry: "software",
  country: "united states",
});

test("catalogRename changes names only and reports unchanged offers", () => {
  const before = [row("amazon", "Amazon"), row("acuity24", "Acuity24"), row("other", "Other")];
  const result = renameCatalogRows(before, [
    { source: "zoho", token: "amazon", name: "AudioTronix" },
    { source: "zoho", token: "acuity24", name: "Acuity24" },
  ]);

  assert.deepEqual(result.changed, [{ key: "zoho:amazon", before: "Amazon", after: "AudioTronix" }]);
  assert.deepEqual(result.unchanged, ["zoho:acuity24"]);
  assert.deepEqual(result.rows, [row("amazon", "AudioTronix"), row("acuity24", "Acuity24"), row("other", "Other")]);
  assert.deepEqual(
    before,
    [row("amazon", "Amazon"), row("acuity24", "Acuity24"), row("other", "Other")],
    "the input is not mutated",
  );
});

test("a rename can clear metadata that described the company the row wrongly named", () => {
  const result = renameCatalogRows(
    [row("amazon", "Amazon")],
    parseCatalogRenames([{ source: "zoho", token: "amazon", name: "AudioTronix", industry: "", country: "" }]),
  );
  assert.deepEqual(result.rows, [{ source: "zoho", token: "amazon", name: "AudioTronix", industry: "", country: "" }]);
  assert.deepEqual(result.changed, [{ key: "zoho:amazon", before: "Amazon", after: "AudioTronix", cleared: true }]);
  assert.throws(() => parseCatalogRenames([{ source: "zoho", token: "x", name: "X", country: 1 }]), /country/);
});

test("an empty offered name does not blank the catalog", () => {
  const result = renameCatalogRows(
    [row("skewahead", "Skew Ahead")],
    [{ source: "zoho", token: "skewahead", name: "" }],
  );
  assert.equal(result.rows[0]?.name, "Skew Ahead");
  assert.deepEqual(result.unchanged, ["zoho:skewahead"]);
});

test("an absent board fails rather than silently applying only part of a correction", () => {
  assert.throws(
    () =>
      renameCatalogRows(
        [row("amazon", "Amazon")],
        [
          { source: "zoho", token: "amazon", name: "AudioTronix" },
          { source: "zoho", token: "typo", name: "Nobody" },
        ],
      ),
    /absent from the catalog: zoho:typo/,
  );
});

test("rename input rejects malformed and duplicate rows", () => {
  assert.throws(() => parseCatalogRenames({}), /JSON array/);
  assert.throws(() => parseCatalogRenames([{ source: "zoho", token: "x" }]), /string name/);
  assert.throws(
    () =>
      parseCatalogRenames([
        { source: "zoho", token: "x", name: "One" },
        { source: "zoho", token: "x", name: "Two" },
      ]),
    /duplicate key zoho:x/,
  );
});

test("the shipped catalog carries every reviewed Zoho name", () => {
  const wanted = parseCatalogRenames(
    JSON.parse(readFileSync("data/contributions/2026-09-04-zoho-names.json", "utf8")) as unknown,
  );
  const catalog = new Map(shippedCatalog().map((item) => [`${item.source}:${item.token}`, item.name]));

  assert.equal(wanted.length, 25);
  for (const rename of wanted) {
    assert.equal(catalog.get(`${rename.source}:${rename.token}`), rename.name, `${rename.source}:${rename.token}`);
  }
});

test("the shipped catalog carries every Zoho name the board audit corrected", () => {
  const wanted = parseCatalogRenames(
    JSON.parse(readFileSync("data/contributions/2026-09-24-zoho-audit.json", "utf8")) as unknown,
  );
  const catalog = new Map(shippedCatalog().map((item) => [`${item.source}:${item.token}`, item.name]));

  assert.equal(wanted.length, 41);
  for (const rename of wanted) {
    assert.equal(catalog.get(`${rename.source}:${rename.token}`), rename.name, `${rename.source}:${rename.token}`);
  }
});
