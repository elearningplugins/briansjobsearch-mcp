import test from "node:test";
import assert from "node:assert/strict";

import { dedupe, dedupeExact, groupRequisitions, collapseLocationSpread } from "../src/core/dedupe.js";
import { normalizeUrl, fuzzyKey, jobId, postingIdOf } from "../src/core/normalize.js";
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
  assert.equal(normalizeUrl("https://acme.com/careers?gh_jid=123"), "https://acme.com/careers?gh_jid=123");
});

test("fuzzyKey ignores word order and job-board noise", () => {
  assert.equal(
    fuzzyKey("Acme Inc", "Senior Product Manager (Remote)"),
    fuzzyKey("Inc Acme", "Product Senior Manager - Full-Time"),
  );
});

test("dedupe collapses the same URL reached with different tracking params", () => {
  const result = dedupe([job(), job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1?utm_campaign=z" })]);
  assert.equal(result.length, 1);
});

test("dedupe collapses the same posting across two hosts and keeps the ATS copy", () => {
  const result = dedupe([
    job({
      source: "careers-pages",
      apply_url: "https://acme.com/careers/product-manager",
      snippet: "a longer snippet from the careers page",
    }),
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

/**
 * A role repeated across dozens of cities is one opening advertised widely.
 * `lever:bluelightconsulting` carried 715 postings that were two roles once per
 * Latin American city, and under a cap they crowd real employers out.
 *
 * The hard part is not collapsing them: it is not collapsing BrainStation,
 * which ran the same title in London, Toronto and New York and meant three
 * jobs. Scale is the only honest signal, so scale is what is asked about.
 */
const at = (company: string, title: string, location: string, posted = "2026-08-20T00:00:00Z"): Job =>
  ({
    id: `${company}-${title}-${location}`,
    title,
    company,
    location,
    remote: false,
    posted_at: posted,
    freshness_confidence: "high",
    source: "lever",
    apply_url: `https://jobs.lever.co/x/${encodeURIComponent(location)}`,
    snippet: "",
    salary: null,
  }) as Job;

test("a handful of cities is several real jobs and is left alone", () => {
  const jobs = ["London", "Toronto", "New York"].map((c) =>
    at("BrainStation", "Business Development Representative", c),
  );
  const out = collapseLocationSpread(jobs);
  assert.equal(out.collapsed, 0);
  assert.equal(out.jobs.length, 3, "all three survive — a reader in New York must still see theirs");
});

test("a role in dozens of cities collapses to one row, and says so", () => {
  const cities = Array.from({ length: 40 }, (_, i) => `City ${i}`);
  const jobs = cities.map((c) => at("Bluelight", "Software Engineer", c));
  const out = collapseLocationSpread(jobs);
  assert.equal(out.jobs.length, 1);
  assert.equal(out.collapsed, 39);
  assert.match(out.roles[0]!, /Bluelight/);
  assert.match(out.roles[0]!, /40 locations/, "the count is named, so the caller can judge it");
});

test("the row kept is the freshest of the group", () => {
  const jobs = [
    at("Bluelight", "QA Engineer", "Managua", "2026-08-01T00:00:00Z"),
    at("Bluelight", "QA Engineer", "León", "2026-08-25T00:00:00Z"),
    ...Array.from({ length: 20 }, (_, i) => at("Bluelight", "QA Engineer", `City ${i}`, "2026-08-10T00:00:00Z")),
  ];
  const out = collapseLocationSpread(jobs);
  assert.equal(out.jobs.length, 1);
  assert.equal(out.jobs[0]!.location, "León", "the surviving row is the one worth acting on");
});

test("only the spread role is collapsed, not the board around it", () => {
  const spread = Array.from({ length: 30 }, (_, i) => at("Bluelight", "Software Engineer", `City ${i}`));
  const real = [at("Bluelight", "Head of Engineering", "Managua"), at("Someone Else", "QA Engineer", "Remote")];
  const out = collapseLocationSpread([...spread, ...real]);
  assert.equal(out.jobs.length, 3, "one collapsed row plus the two genuine postings");
  assert.ok(out.jobs.some((j) => j.title === "Head of Engineering"));
  assert.ok(out.jobs.some((j) => j.company === "Someone Else"));
});

test("the threshold boundary collapses above it and not at it", () => {
  const atMax = Array.from({ length: 10 }, (_, i) => at("Acme", "Engineer", `City ${i}`));
  assert.equal(collapseLocationSpread(atMax, 10).collapsed, 0, "exactly at the limit is left alone");
  const over = Array.from({ length: 11 }, (_, i) => at("Acme", "Engineer", `City ${i}`));
  assert.equal(collapseLocationSpread(over, 10).collapsed, 10, "one past it collapses");
});

test("two requisitions with the same title, company and location keep both links", () => {
  const first = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1", snippet: "Selenium and Java" });
  const second = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/2", snippet: "Playwright" });
  const out = dedupe([first, second]);
  assert.equal(out.length, 1, "grouped into one row, as suspected duplicates");
  const links = [out[0]!.apply_url, ...(out[0]!.alternate_urls ?? [])].sort();
  assert.deepEqual(links, [first.apply_url, second.apply_url], "but neither requisition's link is lost");
});

test("a careers-page mirror of an ATS posting is not listed as an alternate", () => {
  const ats = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1" });
  const mirror = job({ source: "web", apply_url: "https://acme.com/careers/pm", freshness_confidence: "low" });
  const out = dedupe([mirror, ats]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.apply_url, ats.apply_url);
  assert.equal(out[0]!.alternate_urls, undefined, "a mirror is the same posting, not a separate requisition");
});

test("a company named in the request is exempt from the location collapse", () => {
  const cities = Array.from({ length: 40 }, (_, i) => `City ${i}`);
  const jobs = cities.map((c) => at("Bluelight Consulting", "Software Engineer", c));
  const out = collapseLocationSpread(jobs, undefined, ["bluelight consulting"]);
  assert.equal(out.collapsed, 0);
  assert.equal(out.jobs.length, 40, "asking for the company by name shows every location, as the warning promises");
});

test("exact dedupe keeps separate requisitions apart but still folds a mirror into its ATS copy", () => {
  const a = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1" });
  const b = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/2" });
  const mirror = job({ source: "web", apply_url: "https://acme.com/careers/pm", freshness_confidence: "low" });
  const out = dedupeExact([mirror, a, b]);
  assert.deepEqual(out.map((j) => j.apply_url).sort(), [a.apply_url, b.apply_url].sort());
  assert.ok(out.every((j) => !j.alternate_urls));
});

test("requisitions with different link statuses are never grouped into one row", () => {
  const a = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/1", link_status: "confirmed" });
  const b = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/2", link_status: "unconfirmed" });
  assert.equal(groupRequisitions([a, b]).length, 2);
});

test("one Greenhouse posting at its board URL and at the employer's gh_jid page is one row with no alternate", () => {
  const board = job({ apply_url: "https://job-boards.greenhouse.io/acme/jobs/4567890" });
  const employer = job({ apply_url: "https://acme.com/careers/open-roles?gh_jid=4567890" });
  const out = dedupe([board, employer]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.alternate_urls, undefined, "a second address is not a second requisition");
});

test("the posting id is read from an identity parameter or the path", () => {
  assert.equal(postingIdOf("https://acme.com/careers?gh_jid=123"), "123");
  assert.equal(
    postingIdOf("https://jobs.lever.co/acme/4f1c2b7e-8a9d-4c3b-9e2f-1a2b3c4d5e6f"),
    "4f1c2b7e-8a9d-4c3b-9e2f-1a2b3c4d5e6f",
  );
  assert.equal(
    postingIdOf("https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Austin/Senior-SDET_R123456"),
    "r123456",
  );
  assert.equal(postingIdOf("https://acme.com/careers/qa"), null, "no id means identity cannot be told apart");
});

// Staff review finding 12: ASCII-only normalization reduced two Japanese postings at different employers to one empty key, and they folded into one job.
const tokyoDeveloper = job({
  company: "株式会社サンプル",
  title: "ソフトウェア開発者",
  location: "東京",
  apply_url: "https://jobs.lever.co/sample/1",
});
const osakaNurse = job({
  company: "医療法人さくら",
  title: "看護師",
  location: "大阪",
  apply_url: "https://jobs.lever.co/sakura/2",
});

test("postings in non-Latin scripts at different employers stay separate", () => {
  assert.notEqual(
    fuzzyKey(tokyoDeveloper.company, tokyoDeveloper.title),
    fuzzyKey(osakaNurse.company, osakaNurse.title),
  );
  assert.equal(dedupe([tokyoDeveloper, osakaNurse]).length, 2);
  assert.equal(groupRequisitions([tokyoDeveloper, osakaNurse]).length, 2);
});

test("letters with accents survive normalization", () => {
  // ASCII-only normalization read "Café" as "caf", the same company as "Caf".
  assert.notEqual(fuzzyKey("Café", "Développeur"), fuzzyKey("Caf", "Développeur"));
});

test("an identity that normalizes to nothing never groups two postings", () => {
  const a = job({ company: "—", title: "!!!", apply_url: "https://jobs.lever.co/a/1" });
  const b = job({ company: "***", title: "???", apply_url: "https://jobs.lever.co/b/2" });
  assert.equal(dedupe([a, b]).length, 2);
  assert.equal(groupRequisitions([a, b]).length, 2);
});

test("postings with empty normalized identities are not collapsed as one role's location spread", () => {
  const spread = Array.from({ length: 12 }, (_, i) =>
    job({ company: "★", title: "☆", location: `Place ${i}`, apply_url: `https://jobs.lever.co/x${i}/${i}` }),
  );
  assert.equal(collapseLocationSpread(spread).collapsed, 0);
});
