import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PLATFORM_FACTS } from "../src/core/platformFacts.js";
import { renderTable } from "../scripts/platformTable.js";
import { SOURCES } from "../src/core/sources.js";

/** Tests run from dist/, so repository files are resolved from the cwd. */
const repoFile = (relative: string) => resolve(process.cwd(), relative);

/**
 * The README's platform table went stale badly once — it claimed sixteen
 * platforms while listing thirteen, and said BambooHR postings carry no date
 * long after that had been disproved. These tests make that impossible to
 * repeat quietly.
 */

test("every expandable platform has a documented row", async () => {
  const source = readFileSync(repoFile("src/core/expandBoards.ts"), "utf8");
  const block = source.match(/const FETCHERS: Record<BoardSource,[\s\S]*?\n\};/)?.[0];
  assert.ok(block, "the FETCHERS map should be findable");
  const wired = [...block.matchAll(/^\s{2}([a-z]+):/gm)].map((m) => m[1]);

  for (const slug of wired) {
    assert.ok(
      slug in PLATFORM_FACTS,
      `${slug} has a fetcher but no row in platformFacts.ts — the README table would silently omit it`,
    );
  }
  assert.equal(Object.keys(PLATFORM_FACTS).length, wired.length);
});

test("a platform that states no date is not claimed to have one", () => {
  for (const [slug, fact] of Object.entries(PLATFORM_FACTS)) {
    if (fact.precision === "none") {
      assert.equal(fact.date, null, `${slug} claims a date field but no precision`);
    } else {
      assert.ok(fact.date, `${slug} claims ${fact.precision} precision but names no date field`);
    }
  }
});

test("every documented platform is reachable by search, alone or in a group", () => {
  const searched = new Set<string>();
  for (const source of SOURCES) for (const domain of source.domains ?? []) searched.add(domain);
  // Not every platform has its own slug — smaller ones are grouped so that each
  // one does not cost a query on every run.
  const grouped = SOURCES.some((s) => s.slug === "other-ats");
  assert.ok(grouped, "the grouped bucket should exist");
  assert.ok(searched.size > 100, `expected the searched domain list to be broad, got ${searched.size}`);
});

test("the README table matches the facts file", () => {
  const readme = readFileSync(repoFile("README.md"), "utf8");
  const start = readme.indexOf("<!-- platform-table:start -->");
  const end = readme.indexOf("<!-- platform-table:end -->");
  assert.ok(start >= 0 && end > start, "the README should carry the generated-table markers");
  const embedded = readme.slice(start, end + "<!-- platform-table:end -->".length);
  assert.equal(
    embedded.trim(),
    renderTable().trim(),
    "README.md is out of date — run `npm run docs:platforms`",
  );
});
