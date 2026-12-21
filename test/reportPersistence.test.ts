import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

import { renderReport } from "../src/report/html.js";
import { mergeRefreshState, readRefreshState, writeRefreshState } from "../src/core/boardRefresh.js";
import { tempDir } from "./helpers/tempDir.js";
import type { Job } from "../src/core/types.js";

/** Regression tests for review dd277d0 findings 11 and 12: one link rule for cards and summary, and a refresh schedule two sessions can both write. */

const job = (n: number, link_status?: Job["link_status"]): Job => ({
  id: `j${n}`,
  title: `QA Engineer ${n}`,
  company: `Company ${n}`,
  location: "Remote",
  remote: true,
  posted_at: new Date().toISOString(),
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: `https://job-boards.greenhouse.io/c${n}/jobs/${n}`,
  snippet: "",
  salary: null,
  ...(link_status ? { link_status } : {}),
});

test("the link summary counts exactly the cards it marks: unconfirmed ones, never unchecked ones", () => {
  const html = renderReport({ jobs: [job(1, "confirmed"), job(2, "unconfirmed"), job(3)], title: "Mixed" });
  assert.equal((html.match(/link unconfirmed<\/span>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /link not checked/);
  assert.match(html, /1 of the 3 postings has a link that could not be confirmed live/);
  const unchecked = renderReport({ jobs: [job(1), job(2)], title: "Unchecked" });
  assert.doesNotMatch(unchecked, /confirmed live/);
});

test("the unconfirmed badge names a title-only redirect as well as a refused check", () => {
  const html = renderReport({ jobs: [job(1, "unconfirmed")], title: "One" });
  assert.match(html, /redirected to a page that shows the title/);
});

const record = (last_run_at: number, boards: number) => ({
  last_run_at,
  ok: true,
  boards,
  requests: 1,
  succeeded: 1,
  warnings: [],
});

test("two sessions saving the refresh schedule keep each other's newer records", () => {
  const path = join(tempDir("bjs-refresh-merge-"), "refresh.json");
  const t = Date.now();
  // The first session refreshed Hacker News; the second, which read the file before that, refreshed Bluesky.
  writeRefreshState({ "hacker-news": record(t - 1000, 1), bluesky: record(t - 90_000_000, 1) }, path);
  mergeRefreshState({ "hacker-news": record(t - 90_000_000, 1), bluesky: record(t, 7) }, path);
  const merged = readRefreshState(path);
  assert.equal(merged["hacker-news"]?.last_run_at, t - 1000, "the first session's newer run survives");
  assert.equal(merged.bluesky?.boards, 7, "the second session's run is saved");
});

test("a held schedule lock means this run's record is skipped, not written over the holder", () => {
  const path = join(tempDir("bjs-refresh-held-"), "refresh.json");
  const t = Date.now();
  writeRefreshState({ bluesky: record(t - 1000, 1) }, path);
  writeFileSync(`${path}.lock`, "someone-else");
  mergeRefreshState({ bluesky: record(t, 9) }, path);
  assert.equal(readRefreshState(path).bluesky?.boards, 1);
});
