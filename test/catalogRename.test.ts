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

test("rename input is trimmed, and a bad row is named by its position", () => {
  assert.deepEqual(
    parseCatalogRenames([
      { source: " zoho ", token: " amazon ", name: " AudioTronix ", industry: " ", country: " uk " },
    ]),
    [{ source: "zoho", token: "amazon", name: "AudioTronix", industry: "", country: "uk" }],
  );
  const good = { source: "zoho", token: "a", name: "A" };
  assert.throws(() => parseCatalogRenames([good, { source: " ", token: "b", name: "B" }]), /row 2 has no source/);
  assert.throws(() => parseCatalogRenames([good, { source: "zoho", token: " ", name: "B" }]), /row 2 has no token/);
  assert.throws(() => parseCatalogRenames([good, { source: "zoho", token: "b" }]), /row 2 has no string name/);
  assert.throws(
    () => parseCatalogRenames([good, { source: "zoho", token: "b", name: "B", industry: 1 }]),
    /row 2 has a industry that is not a string/,
  );
});

test("a rename that changes only one of industry or country is a change, and says what it cleared", () => {
  const result = renameCatalogRows(
    [row("a", "A"), row("b", "B"), row("c", "C")],
    [
      { source: "zoho", token: "a", name: "A", industry: "" },
      { source: "zoho", token: "b", name: "B", country: "" },
      { source: "zoho", token: "c", name: "C", country: "canada" },
    ],
  );
  assert.deepEqual(result.changed, [
    { key: "zoho:a", before: "A", after: "A", cleared: true },
    { key: "zoho:b", before: "B", after: "B", cleared: true },
    { key: "zoho:c", before: "C", after: "C" },
  ]);
  assert.throws(
    () =>
      renameCatalogRows(
        [row("a", "A")],
        [
          { source: "zoho", token: "x", name: "X" },
          { source: "zoho", token: "y", name: "Y" },
        ],
      ),
    /absent from the catalog: zoho:x, zoho:y/,
  );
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

  assert.equal(wanted.length, 43);
  for (const rename of wanted) {
    assert.equal(catalog.get(`${rename.source}:${rename.token}`), rename.name, `${rename.source}:${rename.token}`);
  }
});
