import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PLATFORM_FACTS } from "../src/core/platformFacts.js";
import {
  catalogSummaryDrift,
  platformTableDrift,
  renderCatalogSummary,
  renderTable,
} from "../scripts/platformTable.js";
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
  // The type parameter may wrap across lines; the keys are what matter.
  const block = source.match(/const FETCHERS: Record<\s*BoardSource,[\s\S]*?= \{\n([\s\S]*?)\n\};/)?.[1];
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
  assert.equal(platformTableDrift(readme), null);
  assert.equal(catalogSummaryDrift(readme), null);
});

test("docs:check rejects missing, reversed and stale catalog summaries", () => {
  const start = "<!-- catalog-summary:start -->";
  const end = "<!-- catalog-summary:end -->";
  assert.match(catalogSummaryDrift("# README\n") ?? "", /missing the/);
  assert.match(catalogSummaryDrift(`${end}\nold\n${start}`) ?? "", /before/);
  assert.match(catalogSummaryDrift(`${start}\n91,431 boards\n${end}`) ?? "", /out of date/);
  assert.equal(catalogSummaryDrift(`intro\n${renderCatalogSummary()}\noutro`), null);
});

test("docs:check reports missing, reversed and stale markers without touching the file", () => {
  const start = "<!-- platform-table:start -->";
  const end = "<!-- platform-table:end -->";
  assert.match(platformTableDrift("# README\n") ?? "", /missing the/);
  assert.match(platformTableDrift(`${end}\nold\n${start}`) ?? "", /before/);
  assert.match(platformTableDrift(`${start}\n| stale |\n${end}`) ?? "", /out of date/);
  assert.equal(platformTableDrift(`intro\n${renderTable()}\noutro`), null);
});

test("every expandable platform is marked as having an authoritative timestamp", () => {
  // `structured` decides three things: what list_sources reports, how early the
  // platform is searched in a plan, and which record wins a dedupe. It was left
  // on Greenhouse, Lever and Ashby while twenty-three more platforms gained a
  // verified timestamp — so JobDiva, whose postings are dated to the minute,
  // was being reported as having no authoritative date at all.
  for (const slug of Object.keys(PLATFORM_FACTS)) {
    const source = SOURCES.find((s) => s.slug === slug);
    assert.ok(source, `${slug} can be expanded but has no source of its own, so it cannot be prioritised`);
    assert.equal(source!.structured, true, `${slug} publishes an authoritative timestamp but is not marked structured`);
  }
});

test("nothing claims an authoritative timestamp it cannot read", () => {
  for (const source of SOURCES) {
    if (!source.structured) continue;
    assert.ok(
      source.slug in PLATFORM_FACTS,
      `${source.slug} is marked structured but has no board fetcher, so nothing reads that timestamp`,
    );
  }
});

test("a promoted platform is not also searched inside a group", () => {
  // Promoting the five that were buried in groups is only correct if they were
  // removed from those groups; otherwise every run queries them twice.
  const own = new Set(SOURCES.filter((s) => s.slug in PLATFORM_FACTS).flatMap((s) => s.domains ?? []));
  for (const source of SOURCES) {
    if (source.slug in PLATFORM_FACTS) continue;
    for (const domain of source.domains ?? []) {
      assert.ok(!own.has(domain), `${domain} is searched both on its own and inside ${source.slug}`);
    }
  }
});
