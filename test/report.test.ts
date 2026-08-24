import test from "node:test";
import assert from "node:assert/strict";

import { renderReport, bucketByAge, relativeAge, pickSponsor, esc } from "../src/report/html.js";
import type { Job } from "../src/core/types.js";

const NOW = Date.parse("2026-08-24T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: "abc123", title: "QA Engineer", company: "Acme", location: "Remote",
    remote: true, posted_at: hoursAgo(3), freshness_confidence: "high",
    source: "greenhouse", apply_url: "https://job-boards.greenhouse.io/acme/jobs/1",
    snippet: "", salary: "$135,000-$170,000", ...overrides,
  };
}

test("ages read as a person would say them", () => {
  assert.equal(relativeAge(hoursAgo(0.5), NOW), "30m ago");
  assert.equal(relativeAge(hoursAgo(3), NOW), "3h ago");
  assert.equal(relativeAge(hoursAgo(50), NOW), "2d ago");
  assert.equal(relativeAge(null, NOW), "date unknown");
});

test("jobs are grouped by age, newest bucket first", () => {
  const buckets = bucketByAge(
    [job({ posted_at: hoursAgo(100) }), job({ posted_at: hoursAgo(2) }), job({ posted_at: hoursAgo(30) })],
    NOW,
  );
  assert.deepEqual(buckets.map((b) => b.label), ["Posted today", "Yesterday", "Earlier this week"]);
});

test("empty buckets are dropped, and undated jobs get their own", () => {
  const buckets = bucketByAge([job({ posted_at: null })], NOW);
  assert.deepEqual(buckets.map((b) => b.label), ["Date unknown"]);
});

test("the sponsor rotation honours weights", () => {
  const sponsors = [
    { campaign: "a", weight: 3, copy: "x", linktext: "A", url: "https://a.test" },
    { campaign: "b", weight: 1, copy: "y", linktext: "B", url: "https://b.test" },
  ];
  assert.equal(pickSponsor(sponsors, () => 0.1)?.campaign, "a");
  assert.equal(pickSponsor(sponsors, () => 0.99)?.campaign, "b");
  assert.equal(pickSponsor([], () => 0.5), null);
  // A zero weight takes a sponsor out of rotation without removing it.
  assert.equal(pickSponsor([{ campaign: "z", weight: 0, copy: "", linktext: "", url: "" }], () => 0.5), null);
});

test("the report is self-contained and shows the essentials", () => {
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA jobs", query: "qa remote" });
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /QA Engineer — Acme/);
  assert.match(html, /\$135,000-\$170,000/);
  assert.match(html, /3h ago/);
  assert.match(html, /job-boards\.greenhouse\.io\/acme\/jobs\/1/);
  // No external CSS or JS: it has to work from a file:// URL.
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
});

test("a missing salary is stated rather than left blank", () => {
  const html = renderReport({ jobs: [job({ salary: null })], now: NOW });
  assert.match(html, /salary not stated/);
});

test("lower-confidence dates are labelled in the page", () => {
  const html = renderReport({ jobs: [job({ freshness_confidence: "medium" })], now: NOW });
  assert.match(html, /medium confidence/);
});

test("analytics is on by default and can be switched off", () => {
  const on = renderReport({ jobs: [job()], now: NOW });
  assert.match(on, /simpleanalyticscdn\.com/);

  const off = renderReport({ jobs: [job()], now: NOW, analytics: false });
  assert.doesNotMatch(off, /simpleanalytics/i);
});

test("the analytics beacon carries no search terms", () => {
  const html = renderReport({ jobs: [job()], now: NOW, query: "senior qa engineer fintech" });
  const beacon = html.slice(html.indexOf("simpleanalytics"));
  assert.doesNotMatch(beacon, /senior qa engineer|fintech/);
});

test("the sponsor slot renders with its campaign and link", () => {
  const html = renderReport({
    jobs: [job()], now: NOW,
    sponsors: [{ campaign: "remote-rocketship", copy: "Find more remote jobs at", linktext: "Remote Rocketship", url: "https://remoterocketship.com" }],
  });
  assert.match(html, /data-campaign="remote-rocketship"/);
  assert.match(html, /rel="noopener sponsored"/);
});

test("job text is escaped, so a posting cannot inject markup", () => {
  const html = renderReport({
    jobs: [job({ title: '<img src=x onerror=alert(1)>', company: '"</li><script>bad()</script>' })],
    now: NOW,
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>bad\(\)/);
  assert.match(html, /&lt;img src=x/);
});

test("esc covers the characters that matter", () => {
  assert.equal(esc(`<&">'`), "&lt;&amp;&quot;&gt;&#39;");
});

test("operator diagnostics never reach the reader's page", () => {
  // A job seeker has no use for sweep counts or rate-limit notices.
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /Notes:/);
  assert.doesNotMatch(html, /class="warn"/);
});

test("clicking a job marks it reviewed, and ticking it opens the job", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  // Both directions, as briansjobsearch.com wires them.
  assert.match(html, /link\.addEventListener\("click"/);
  assert.match(html, /box\.checked = true/);
  assert.match(html, /window\.open\(link\.href/);
  // Unticking must not open anything.
  assert.match(html, /if \(box\.checked && link\)/);
});

test("the page is branded as the site, with the search as the subtitle", () => {
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA jobs", query: "past week" });
  // The site's own title, centred at the top — not the query.
  assert.match(html, /<h1>Brian&#39;s Job Search<\/h1>/);
  assert.match(html, /h1 \{ font-size: 3rem; text-align: center/);
  assert.match(html, /<strong>QA jobs<\/strong>/);
  assert.match(html, /<main>/);
});
