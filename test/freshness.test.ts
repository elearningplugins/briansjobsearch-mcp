import test from "node:test";
import assert from "node:assert/strict";

import { filterFreshness } from "../src/core/freshness.js";
import type { Job } from "../src/core/types.js";

const NOW = Date.parse("2026-08-22T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

function job(posted_at: string | null, id = "x"): Job {
  return {
    id,
    title: "Product Manager",
    company: "Acme",
    location: "Remote",
    remote: true,
    posted_at,
    freshness_confidence: posted_at ? "high" : "low",
    source: "greenhouse",
    apply_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    snippet: "",
    salary: null,
  };
}

test("keeps postings inside the window and drops the ones outside it", () => {
  const result = filterFreshness([job(hoursAgo(2), "a"), job(hoursAgo(40), "b")], 24, NOW);
  assert.deepEqual(
    result.kept.map((j) => j.id),
    ["a"],
  );
  assert.deepEqual(
    result.droppedStale.map((j) => j.id),
    ["b"],
  );
});

test("a posting exactly at the window edge is still fresh", () => {
  const result = filterFreshness([job(hoursAgo(24), "edge")], 24, NOW);
  assert.equal(result.kept.length, 1);
});

test("an untimestamped posting is kept, flagged low, and reported as unknown", () => {
  const result = filterFreshness([job(null, "u")], 24, NOW);
  assert.equal(result.kept.length, 1);
  assert.equal(result.kept[0].posted_at, null);
  assert.equal(result.kept[0].freshness_confidence, "low");
  assert.equal(result.unknown.length, 1);
  assert.equal(result.droppedStale.length, 0);
});

test("an unparseable timestamp is treated as unknown, not as fresh", () => {
  const result = filterFreshness([job("not a date", "bad")], 24, NOW);
  assert.equal(result.unknown.length, 1);
  assert.equal(result.kept[0].posted_at, null);
  assert.equal(result.kept[0].freshness_confidence, "low");
});

test("a future timestamp is a broken feed, not a fresh posting", () => {
  const result = filterFreshness([job(hoursAgo(-48), "future")], 24, NOW);
  assert.equal(result.unknown.length, 1);
  assert.equal(result.kept[0].posted_at, null);
});

test("a wider window keeps what a 24-hour window rejected", () => {
  const jobs = [job(hoursAgo(40), "b")];
  assert.equal(filterFreshness(jobs, 24, NOW).kept.length, 0);
  assert.equal(filterFreshness(jobs, 72, NOW).kept.length, 1);
});
