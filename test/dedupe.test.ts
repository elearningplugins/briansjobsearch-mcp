import test from "node:test";
import assert from "node:assert/strict";

import { dedupe } from "../src/core/dedupe.js";
import { normalizeUrl, fuzzyKey, jobId } from "../src/core/normalize.js";
import type { Job } from "../src/core/types.js";

function job(overrides: Partial<Job> = {}): Job {
  const base: Job = {
    id: "x",
    title: "Product Manager",
    company: "Acme",
    location: "Remote",
    remote: true,
    posted_at: "2026-08-22T00:00:00.000Z",
    freshness_confidence: "high",
    source: "greenhouse",
    apply_url: "https://job-boards.greenhouse.io/acme/jobs/1",
    snippet: "snippet",
    salary: null,
    ...overrides,
  };
  return { ...base, id: jobId(base.apply_url) };
}

test("normalizeUrl strips tracking params, www, and trailing slashes", () => {
  assert.equal(
    normalizeUrl("http://www.Boards.greenhouse.io/acme/jobs/1/?utm_source=x&gh_src=y"),
    "https://boards.greenhouse.io/acme/jobs/1",
  );
});

test("normalizeUrl keeps params that identify the posting", () => {
  assert.equal(
    normalizeUrl("https://acme.com/careers?gh_jid=123"),
    "https://acme.com/careers?gh_jid=123",
  );
});

test("fuzzyKey ignores word order and job-board noise", () => {
  assert.equal(
    fuzzyKey("Acme Inc", "Senior Product Manager (Remote)"),
    fuzzyKey("Inc Acme", "Product Senior Manager - Full-Time"),
  );
});

test("dedupe collapses the same URL reached with different tracking params", () => {
  const result = dedupe([
    job(),
    job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1?utm_campaign=z" }),
  ]);
  assert.equal(result.length, 1);
});

test("dedupe collapses the same posting across two hosts and keeps the ATS copy", () => {
  const result = dedupe([
    job({ source: "careers-pages", apply_url: "https://acme.com/careers/product-manager", snippet: "a longer snippet from the careers page" }),
    job({ source: "greenhouse", apply_url: "https://job-boards.greenhouse.io/acme/jobs/1" }),
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].source, "greenhouse");
});

test("dedupe prefers a first-party ATS over an aggregator repost", () => {
  const result = dedupe([
    job({ source: "builtin", apply_url: "https://builtin.com/job/9" }),
    job({ source: "lever", apply_url: "https://jobs.lever.co/acme/9" }),
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].source, "lever");
});

test("dedupe keeps genuinely different postings", () => {
  const result = dedupe([
    job(),
    job({ title: "Data Engineer", apply_url: "https://job-boards.greenhouse.io/acme/jobs/2" }),
    job({ company: "Globex", apply_url: "https://job-boards.greenhouse.io/globex/jobs/1" }),
  ]);
  assert.equal(result.length, 3);
});

test("dedupe does not collapse postings that are missing a title or company", () => {
  const result = dedupe([
    job({ title: "", apply_url: "https://acme.com/careers/a" }),
    job({ title: "", apply_url: "https://acme.com/careers/b" }),
  ]);
  assert.equal(result.length, 2);
});

test("a hit must live on the platform its query targeted", async () => {
  const { matchesTargetSource } = await import("../src/core/findJobs.js");

  assert.equal(matchesTargetSource("https://job-boards.greenhouse.io/acme/jobs/1", "greenhouse"), true);
  // An engine that ignored the site: operator and answered with something else.
  assert.equal(matchesTargetSource("https://stdhub.org/es/some-news-article", "greenhouse"), false);
  // ADP is one source spanning two domains; both count.
  assert.equal(matchesTargetSource("https://myjobs.adp.com/x/job/1", "adp"), true);
  // The generic sweeps have no fixed domain, so nothing to check.
  assert.equal(matchesTargetSource("https://acme.com/careers/pm", "careers-pages"), true);
});

// --- One opening, two geographies -------------------------------------------
// The same job is routinely posted to several regions with the title reworded.
// Upgrade ran "Senior QA Automation Engineer (Platform)" for the US and
// "Senior QA Automation Developer (Platform)" for Canada on the same day, with
// descriptions 99.9% identical. Keyed on the raw title they read as two jobs.

test("engineer and developer name the same job", () => {
  assert.equal(
    fuzzyKey("Upgrade", "Senior QA Automation Engineer (Platform)", "Remote"),
    fuzzyKey("Upgrade", "Senior QA Automation Developer (Platform)", "Remote"),
  );
});

test("one title in several cities is several jobs", () => {
  // BrainStation ran three Business Development Representative roles at once,
  // in London, Toronto and New York — three job ids, two of them dropped by a
  // company+title key, so a reader in New York saw only London.
  const keys = ["London", "Toronto", "New York"].map((city) =>
    fuzzyKey("BrainStation", "Business Development Representative", city),
  );
  assert.equal(new Set(keys).size, 3, "cities must not collapse into one row");
});

test("the same role in the same city still collapses", () => {
  // Location widens the key; it must not stop a genuine repeat collapsing.
  assert.equal(
    fuzzyKey("BrainStation", "Business Development Representative", "New York"),
    fuzzyKey("brainstation", "business development representative", "new york"),
  );
});

test("QA and Quality Assurance are the same words", () => {
  assert.equal(fuzzyKey("Acme", "QA Engineer"), fuzzyKey("Acme", "Quality Assurance Engineer"));
});

test("seniority still separates openings", () => {
  // "Test Engineer" and "Senior Test Engineer" are different jobs; collapsing
  // them would hide one.
  assert.notEqual(fuzzyKey("Acme", "Test Engineer"), fuzzyKey("Acme", "Senior Test Engineer"));
  assert.notEqual(fuzzyKey("Divergent", "Quality Engineer"), fuzzyKey("Divergent", "Senior Test Engineer"));
});

test("SDET is deliberately not folded into Software Engineer in Test", () => {
  // They name one discipline, but Goods & Services ran both titles at once for
  // genuinely different openings — Java/Selenium versus Playwright/TypeScript,
  // only 33% alike. A missing job is worse than a repeated one.
  assert.notEqual(
    fuzzyKey("Goods & Services", "Senior Software Engineer in Test"),
    fuzzyKey("Goods & Services", "Senior SDET"),
  );
});

test("different companies never merge on title alone", () => {
  assert.notEqual(fuzzyKey("Novara", "QA Automation Engineer"), fuzzyKey("ParetoHealth", "QA Automation Engineer"));
});
