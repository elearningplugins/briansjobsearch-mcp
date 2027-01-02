#!/usr/bin/env node
// Rewrites test/fixtures/recall/baseline.json from the built matcher and prints what each search gained and lost; review every loss before committing.
import { readFileSync, writeFileSync } from "node:fs";

const { RECALL_SEARCHES, recallPaths, matchingIds } = await import("../dist/test/helpers/recallSearches.js");
const FIXTURE = new URL("../test/fixtures/recall/", import.meta.url);
const { postings } = JSON.parse(readFileSync(new URL("postings.json", FIXTURE), "utf8"));
const baselineUrl = new URL("baseline.json", FIXTURE);
let previous;
try {
  previous = JSON.parse(readFileSync(baselineUrl, "utf8"));
} catch {
  previous = {};
}
const titleOf = new Map(postings.map((posting) => [posting.id, posting.title]));
const next = {};
for (const [name, { roles, breadth }] of Object.entries(RECALL_SEARCHES)) {
  for (const [path, widened] of Object.entries(recallPaths(roles, breadth))) {
    const key = `${name} / ${path}`;
    const ids = [...matchingIds(postings, widened)].sort();
    const before = new Set(previous[key] ?? []);
    const added = ids.filter((id) => !before.has(id));
    const lost = [...before].filter((id) => !ids.includes(id));
    next[key] = ids;
    console.log(`${key}: ${before.size} -> ${ids.length}, added ${added.length}, lost ${lost.length}`);
    for (const id of lost) console.log(`  lost: ${titleOf.get(id) ?? id}`);
  }
}
writeFileSync(baselineUrl, `${JSON.stringify(next, null, 1)}\n`);
