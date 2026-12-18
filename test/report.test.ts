import test from "node:test";
import assert from "node:assert/strict";

import {
  renderReport,
  windowLabel,
  relativeAge,
  pickSponsor,
  esc,
  snapWindow,
  engagementLabel,
  countInWindow,
} from "../src/report/html.js";
import type { Job } from "../src/core/types.js";

const NOW = Date.parse("2026-08-24T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: "abc123",
    title: "QA Engineer",
    company: "Acme",
    location: "Remote",
    remote: true,
    posted_at: hoursAgo(3),
    freshness_confidence: "high",
    source: "greenhouse",
    apply_url: "https://job-boards.greenhouse.io/acme/jobs/1",
    snippet: "",
    salary: "$135,000-$170,000",
    ...overrides,
  };
}

test("ages read as a person would say them", () => {
  assert.equal(relativeAge(hoursAgo(0.5), NOW), "30m ago");
  assert.equal(relativeAge(hoursAgo(3), NOW), "3h ago");
  assert.equal(relativeAge(hoursAgo(50), NOW), "2d ago");
  assert.equal(relativeAge(null, NOW), "date unknown");
});

test("windows are labelled the way the site labels them", () => {
  assert.equal(windowLabel("24"), "Past 24 Hours");
  assert.equal(windowLabel("48"), "Past 48 Hours");
  assert.equal(windowLabel("72"), "Past 72 Hours");
  assert.equal(windowLabel("168"), "Past Week");
  assert.equal(windowLabel("all"), "All");
});

test("the heading is the search theme next to the selected window", () => {
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA", window: "24" });
  assert.match(html, /<h3><span id="section-theme">QA<\/span> -/);
  // The matching option is selected.
  assert.match(html, /<option value="24" selected>/);
});

test("every window is an option, each showing how many jobs are in it", () => {
  const html = renderReport({
    jobs: [job({ posted_at: hoursAgo(2) }), job({ posted_at: hoursAgo(40) }), job({ posted_at: hoursAgo(100) })],
    now: NOW,
  });
  assert.match(html, /<option value="24"[^>]*>Past 24 Hours \(1\)<\/option>/);
  assert.match(html, /<option value="48"[^>]*>Past 48 Hours \(2\)<\/option>/);
  assert.match(html, /<option value="168"[^>]*>Past Week \(3\)<\/option>/);
  // An empty window stays visible but cannot be chosen.
  assert.match(html, /<option value="1" disabled>Past Hour \(0\)<\/option>/);
});

test("the checkbox uses the site's own styling", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /input\[type=checkbox\]:checked::after/);
  assert.match(html, /transform: rotate\(45deg\)/);
});

test("reviewing a job ticks it without fading the row", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /\.done \{ opacity/);
  assert.doesNotMatch(html, /classList\.toggle\("done"/);
});

test("jobs are listed newest first, in one list", () => {
  // Titles chosen not to collide with the "Older than …" option labels.
  const html = renderReport({
    jobs: [
      job({ title: "Staler role", posted_at: hoursAgo(50) }),
      job({ title: "Fresher role", posted_at: hoursAgo(2) }),
    ],
    now: NOW,
  });
  assert.ok(html.indexOf("Fresher role") < html.indexOf("Staler role"));
  assert.equal((html.match(/<ul class="jobs">/g) ?? []).length, 1);
});

test("the sponsor rotation honours weights", () => {
  const sponsors = [
    { campaign: "a", weight: 3, copy: "x", linktext: "A", url: "https://a.test" },
    { campaign: "b", weight: 1, copy: "y", linktext: "B", url: "https://b.test" },
  ];
  assert.equal(pickSponsor(sponsors, () => 0.1)?.campaign, "a");
  assert.equal(pickSponsor(sponsors, () => 0.99)?.campaign, "b");
  assert.equal(
    pickSponsor([], () => 0.5),
    null,
  );
  // A zero weight takes a sponsor out of rotation without removing it.
  assert.equal(
    pickSponsor([{ campaign: "z", weight: 0, copy: "", linktext: "", url: "" }], () => 0.5),
    null,
  );
});

test("the report is self-contained and shows the essentials", () => {
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA jobs", query: "qa remote" });
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /QA Engineer<\/a>/);
  assert.match(html, /class="company">Acme</);
  assert.match(html, /\$135,000-\$170,000/);
  assert.match(html, /3h ago/);
  assert.match(html, /job-boards\.greenhouse\.io\/acme\/jobs\/1/);
  assert.match(html, /View job/);
  // No external CSS or JS: it has to work from a file:// URL.
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
});

test("a missing salary is stated rather than left blank", () => {
  const html = renderReport({ jobs: [job({ salary: null })], now: NOW });
  assert.match(html, /salary not stated/);
});

test("a date that is good to the day carries no badge", () => {
  // Most platforms date by the day, so this is the ordinary case, not a
  // caveat: badging it put a label on a large share of the cards that no
  // reader would act on.
  const html = renderReport({ jobs: [job({ freshness_confidence: "medium" })], now: NOW });
  assert.doesNotMatch(html, /dated to the day/);
  assert.doesNotMatch(html, /medium confidence/, "the old wording told a reader nothing");
});

test("a posting with no date at all says the date is unknown", () => {
  // "low confidence" read as doubt about the job. The job is real; only its
  // age is missing, because the platform publishes none.
  const html = renderReport({ jobs: [job({ freshness_confidence: "low", posted_at: null })], now: NOW });
  assert.match(html, /date unknown/);
});

test("the sponsor slot renders with its campaign and link", () => {
  const html = renderReport({
    jobs: [job()],
    now: NOW,
    sponsors: [
      {
        campaign: "remote-rocketship",
        copy: "Find more remote jobs at",
        linktext: "Remote Rocketship",
        url: "https://remoterocketship.com",
      },
    ],
  });
  assert.match(html, /data-campaign="remote-rocketship"/);
  assert.match(html, /rel="noopener noreferrer sponsored"/);
  // The site renders its ad as <p class="notice" id="resumeAd">.
  assert.match(html, /<p class="notice" id="resumeAd"/);
});

test("job text is escaped, so a posting cannot inject markup", () => {
  const html = renderReport({
    jobs: [job({ title: "<img src=x onerror=alert(1)>", company: '"</li><script>bad()</script>' })],
    now: NOW,
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>bad\(\)/);
  assert.match(html, /&lt;img src=x/);
});

test("esc covers the characters that matter", () => {
  assert.equal(esc(`<&">'`), "&lt;&amp;&quot;&gt;&#39;");
});

test("there is no hide-reviewed control", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /hide-done|Hide reviewed/);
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

test("the page is branded as the site", () => {
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA jobs", query: "past week" });
  // The site's own title at the top — not the query.
  assert.match(html, /<h1>Brian&#39;s Job Search<\/h1>/);
  assert.match(html, /<main>/);
  // The counts belong to the heading above the list, not under the title.
  assert.doesNotMatch(html, /class="sub"/);
});

test("the footer matches the site's", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /Methodology from <a[^>]+https:\/\/briansjobsearch\.com[^>]*>Brian&#39;s Job Search<\/a>/);
  assert.match(html, /Created by <a[^>]+linkedin\.com[^>]*>Brian Batt<\/a> - Copyright 2024-2026/);
  assert.match(html, /Find more jobs at <a[^>]+remoterocketship\.com\/\?ref=briansjobsearch/);
  assert.match(html, /briansjobsearch\.beehiiv\.com/);
  assert.match(html, /advertise\.html/);
});

test("the site's own stylesheet is used rather than a reimplementation", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  // Hand-porting it drifted repeatedly; the whole file is embedded instead.
  assert.match(html, /input\[type=checkbox\]:checked::after/);
  assert.match(html, /--standard-border-radius/);
  assert.match(html, /transform: rotate\(45deg\)/);
});

test("the checkbox is not stretched by the row layout", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /align-items: start/);
});

test("the report opens on 24 hours when that window has jobs", async () => {
  const { pickWindow } = await import("../src/report/html.js");
  assert.equal(pickWindow([job({ posted_at: hoursAgo(3) })], NOW), "24");
});

test("an empty 24 hours widens until something is in view", async () => {
  const { pickWindow } = await import("../src/report/html.js");
  assert.equal(pickWindow([job({ posted_at: hoursAgo(40) })], NOW), "48");
  assert.equal(pickWindow([job({ posted_at: hoursAgo(60) })], NOW), "72");
  assert.equal(pickWindow([job({ posted_at: hoursAgo(100) })], NOW), "168");
  assert.equal(pickWindow([job({ posted_at: hoursAgo(400) })], NOW), "720");
  // Older than a month, or undated: show everything rather than nothing.
  assert.equal(pickWindow([job({ posted_at: hoursAgo(2000) })], NOW), "all");
  assert.equal(pickWindow([job({ posted_at: null })], NOW), "all");
  assert.equal(pickWindow([], NOW), "all");
});

test("the widened window is the one named in the heading and the dropdown", () => {
  // Everything here is days old, so a 24-hour default would show an empty page.
  const html = renderReport({ jobs: [job({ posted_at: hoursAgo(100) })], now: NOW, title: "QA" });
  assert.match(html, /<option value="168" selected>/);
});

test("an explicit window is respected even when it is empty", () => {
  const html = renderReport({ jobs: [job({ posted_at: hoursAgo(100) })], now: NOW, window: "24" });
  // Disabled because empty, but still the selected option.
  assert.match(html, /<option value="24" selected disabled>/);
});

test("the results heading is an h3, as the site builds it", () => {
  // The site's stylesheet forces h2 to text-align:left, so an h2 heading would
  // sit off to the side while everything around it is centred.
  const html = renderReport({ jobs: [job()], now: NOW, title: "QA" });
  assert.match(html, /<h3><span id="section-theme">/);
  assert.doesNotMatch(html, /<h2><span id="section-theme">/);
});

test("the heading carries no separate count, since the picker shows them", () => {
  const html = renderReport({ jobs: [job(), job({ id: "b" })], now: NOW, title: "QA" });
  assert.doesNotMatch(html, /section-count/);
  assert.match(html, /Past 24 Hours \(2\)/);
});

test("the picker matches the site's own time filter", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  // Same id, same rendered width, and the site's select rules supply the rest.
  assert.match(html, /<select id="timeFilter"/);
  assert.match(html, /width: 204px/);
  assert.match(html, /font-size: 1\.15rem/);
});

test("dark mode comes from the site's own scheme", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /--accent: #ffb300/);
});

test("a divider separates the sponsor from the window buttons", () => {
  const html = renderReport({
    jobs: [job()],
    now: NOW,
    sponsors: [{ campaign: "x", copy: "c", linktext: "L", url: "https://x.test" }],
  });
  const ad = html.indexOf("resumeAd");
  const rule = html.indexOf("<hr>");
  const heading = html.indexOf("section-theme");
  assert.ok(ad < rule && rule < heading, "the rule sits between the ad and the results");
});

test("no divider is left behind when there is no sponsor", () => {
  const html = renderReport({ jobs: [job({ link_status: "confirmed" })], now: NOW });
  assert.doesNotMatch(html, /<hr>/);
});

test("a newly generated report starts with nothing ticked", () => {
  // file:// pages share one origin, so an unscoped key would inherit the marks
  // from whatever report was opened last.
  const a = renderReport({ jobs: [job()], now: NOW });
  const b = renderReport({ jobs: [job()], now: NOW + 60_000 });
  assert.match(a, new RegExp(`bjs-reviewed:${NOW}`));
  assert.match(b, new RegExp(`bjs-reviewed:${NOW + 60_000}`));
  assert.notEqual(a.match(/bjs-reviewed:\d+/)?.[0], b.match(/bjs-reviewed:\d+/)?.[0]);
});

test("the options are the site's, in the site's order", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  const labels = [...html.matchAll(/<option value="[^"]+"[^>]*>([^(]+) \(/g)].map((m) => m[1].trim());
  assert.deepEqual(labels, [
    "All",
    "Past Hour",
    "Past 4 Hours",
    "Past 8 Hours",
    "Past 12 Hours",
    "Past 24 Hours",
    "Past 48 Hours",
    "Past 72 Hours",
    "Past Week",
    "Past Month",
    "Older than 1 month",
    "Older than 3 months",
    "Older than 6 months",
  ]);
});

test("?mode forces the theme, as the site allows", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /new URLSearchParams\(location\.search\)\.get\("mode"\)/);
  assert.match(html, /classList\.add\("dark-mode"\)/);
  assert.match(html, /classList\.add\("light-mode"\)/);
  // Those classes only mean something because the site's sheet defines them.
  assert.match(html, /\.dark-mode/);
  assert.match(html, /\.light-mode/);
});

test("the older-than ranges select stale postings, not fresh ones", async () => {
  const { countInWindow } = await import("../src/report/html.js");
  const jobs = [
    job({ posted_at: hoursAgo(2) }), // today
    job({ posted_at: hoursAgo(24 * 45) }), // ~6 weeks
    job({ posted_at: hoursAgo(24 * 200) }), // ~7 months
  ];
  assert.equal(countInWindow(jobs, "24", NOW), 1);
  assert.equal(countInWindow(jobs, "older1month", NOW), 2);
  assert.equal(countInWindow(jobs, "older3months", NOW), 1);
  assert.equal(countInWindow(jobs, "older6months", NOW), 1);
  assert.equal(countInWindow(jobs, "all", NOW), 3);
});

test("a report never opens on an older-than range", async () => {
  const { pickWindow } = await import("../src/report/html.js");
  // Everything is months old, but the answer is "All", not "Older than 3 months".
  assert.equal(pickWindow([job({ posted_at: hoursAgo(24 * 200) })], NOW), "all");
});

test("the whole card opens the job, without nesting a control in a link", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  // A stretched pseudo-element covers the card, so the checkbox stays a
  // sibling of the link rather than being nested inside it (invalid, and it
  // would break keyboard use).
  assert.match(html, /a\.title::after \{ content: ""; position: absolute; inset: 0/);
  assert.doesNotMatch(html, /<a[^>]*>\s*<input/);
});

test("salary sits in its own column, alongside the action", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /<div class="job-side">/);
  assert.match(html, /class="salary">\$135,000-\$170,000</);
});

test("only the job title reads as a link", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  // The title uses the site's link colour; nothing else in a row does.
  assert.match(html, /a\.title \{[^}]*color: var\(--linktext\)/);
  assert.doesNotMatch(html, /\.meta \.age \{ color: var\(--accent\)/);
  assert.doesNotMatch(html, /\.view \{[^}]*color: var\(--accent\)/);
  assert.doesNotMatch(html, /\.badge \{[^}]*color: var\(--accent\)/);
});

test("hovering a card changes only the title's underline", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.match(html, /a\.title:hover \{ text-decoration: underline; \}/);
  // The card border, its shadow and the action text all stay put.
  assert.doesNotMatch(html, /li\.job:hover/);
});

test("the ATS is not named on each row", () => {
  // The apply URL already says where it lives; repeating it is noise.
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /via greenhouse/);
  assert.doesNotMatch(html, /class="source"/);
});

test("undated jobs sit in their own collapsed section, not in the dated list", () => {
  const html = renderReport({
    jobs: [job({ title: "Dated role" }), job({ id: "u", title: "Undated role", posted_at: null })],
    now: NOW,
  });
  assert.match(html, /<details class="undated">/);
  assert.match(html, /No date found \(1\)/);
  // The dated list must come first, and must not contain the undated one.
  const mainList = html.slice(html.indexOf('<ul class="jobs">'), html.indexOf("<details"));
  assert.match(mainList, /Dated role/);
  assert.doesNotMatch(mainList, /Undated role/);
});

test("no undated section appears when every job has a date", () => {
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /<details class="undated">/);
});

test("the window picker counts only dated jobs", () => {
  const html = renderReport({
    jobs: [job({ posted_at: hoursAgo(2) }), job({ id: "u", posted_at: null })],
    now: NOW,
  });
  // An undated job cannot belong to "Past 24 Hours".
  assert.match(html, /Past 24 Hours \(1\)/);
});

// --- Off-list windows -------------------------------------------------------
// The page offers ten fixed ranges. Asking for anything else — "336" for a
// fortnight — used to select no option at all, so the browser fell back to the
// first one and silently showed a different set of jobs than was asked for.

test("an off-list window widens to the next range up, never down", () => {
  // Widening keeps every job that was asked for, merely labelled generously.
  // Narrowing would hide half of them, which is the failure that matters.
  assert.equal(snapWindow("336"), "720");
  assert.equal(snapWindow("100"), "168");
  assert.equal(snapWindow("30"), "48");
});

test("windows the page already offers pass through untouched", () => {
  for (const w of ["1", "24", "72", "168", "720", "all"]) assert.equal(snapWindow(w), w);
});

test("a window wider than every range becomes all", () => {
  assert.equal(snapWindow("2000"), "all");
  assert.equal(snapWindow("99999"), "all");
});

test("nonsense and absent windows fall back to the automatic choice", () => {
  assert.equal(snapWindow("nonsense"), undefined);
  assert.equal(snapWindow(""), undefined);
  assert.equal(snapWindow(undefined), undefined);
  assert.equal(snapWindow("-5"), undefined);
});

test("a rendered report always has exactly one selected window", () => {
  const jobs = [
    {
      id: "x",
      title: "QA Engineer",
      company: "Co",
      location: "Remote",
      remote: true,
      posted_at: new Date(Date.now() - 200 * 3600_000).toISOString(),
      freshness_confidence: "high" as const,
      source: "greenhouse",
      apply_url: "https://job-boards.greenhouse.io/co/jobs/1",
      snippet: "",
      salary: null,
    },
  ];
  for (const w of ["336", "24", "all", "nonsense", undefined]) {
    const html = renderReport({ jobs, window: w as never });
    const selected = (html.match(/<option[^>]*\sselected[^>]*>/g) ?? []).length;
    assert.equal(selected, 1, `window ${w} produced ${selected} selected options`);
  }
});

test("a contract, temp or internship posting says so", () => {
  // These sit in the same list as permanent roles and read identically until
  // opened. Applying to a five-month contract thinking it is a staff job
  // wastes everybody's time.
  assert.equal(engagementLabel("QA Analyst (Contractor – Ireland)"), "contract");
  assert.equal(engagementLabel("Manual QA Engineer (Contract to Hire)"), "contract");
  assert.equal(engagementLabel("QA Engineer Intern - Unpaid"), "internship");
  assert.equal(engagementLabel("Data Quality Assurance Engineer (Temporary)"), "temporary");
  assert.equal(engagementLabel("Part Time Admin"), "part time");
});

test("a permanent role gets no badge, and neither does a false positive", () => {
  assert.equal(engagementLabel("Senior QA Engineer"), null);
  // Read from the title only: bodies discuss contractors in passing constantly,
  // and a wrong badge is worse than a missing one.
  assert.equal(engagementLabel("Contracts Manager, Legal"), null, '"contracts" is not "contract"');
  assert.equal(engagementLabel("Internal Tools Engineer"), null, '"internal" is not "intern"');
});

test("a hybrid posting is badged like a remote one", () => {
  // Hybrid answers the same question remote does, so it reads the same way.
  const html = renderReport({ jobs: [job({ remote: false, workplace: "hybrid" })], now: NOW });
  assert.match(html, /badge hybrid">hybrid</);
  assert.doesNotMatch(html, />remote</, "it is not both");
});

test("an onsite or unstated posting carries no arrangement badge", () => {
  // Silence is not onsite: most boards publish no workplace field at all, and
  // a badge on every card would say nothing.
  for (const workplace of ["onsite", null, undefined] as const) {
    // A real address: the default fixture location is "Remote", which now
    // earns the badge on its own and would be testing the opposite thing.
    const html = renderReport({ jobs: [job({ remote: false, workplace, location: "Austin, TX" })], now: NOW });
    assert.doesNotMatch(html, /badge hybrid/);
    assert.doesNotMatch(html, />remote</);
  }
});

test("the dropdown's count and the rows it shows are the same set", () => {
  // The count used the exact age and the row carried toFixed(1), so a posting
  // 1.04 hours old was excluded from "past hour" and displayed by it: a list
  // of six under a heading saying four.
  const jobs = [
    job({ id: "a", apply_url: "https://x/a", posted_at: new Date(NOW - 1.04 * 3_600_000).toISOString() }),
    job({ id: "b", apply_url: "https://x/b", posted_at: new Date(NOW - 0.5 * 3_600_000).toISOString() }),
  ];
  assert.equal(countInWindow(jobs, "1", NOW), 1, "only the half-hour-old posting is inside the hour");

  const html = renderReport({ jobs, now: NOW, window: "1" });
  const ages = [...html.matchAll(/data-age="([^"]+)"/g)].map((m) => Number(m[1]));
  // The page filters on `age <= 1`, so no row may round its way under the line.
  assert.equal(ages.filter((a) => a <= 1).length, 1, "the page shows exactly what the count promised");
});

test("a card cannot say Remote by the company and carry no remote badge", () => {
  // The location line prints "Remote ·" from the location text, so the badge
  // has to read the same text or the two halves of one card disagree.
  const html = renderReport({
    jobs: [job({ remote: false, workplace: null, location: "Remote, REMOTE, us" })],
    now: NOW,
  });
  assert.match(html, /Remote ·/, "the location line says remote");
  assert.match(html, /class="badge">remote</, "so the badge must too");
});

test("a report phones nobody", () => {
  // Reports used to embed a Simple Analytics tag, so opening one — including a
  // file saved to disk, or one passed to someone else — made an outbound
  // request. A local list of job postings has no business calling home.
  const html = renderReport({ jobs: [job()], now: NOW });
  assert.doesNotMatch(html, /simpleanalytics/i);
  assert.doesNotMatch(html, /<script[^>]+src=/i, "no third-party script of any kind");
});

test("a job whose apply link is not an absolute http(s) URL is refused, not rendered", () => {
  for (const apply_url of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "/jobs/1",
    "",
    "vbscript:x",
  ]) {
    assert.throws(
      () => renderReport({ jobs: [job({ apply_url })], now: NOW }),
      /apply link/,
      `apply_url ${JSON.stringify(apply_url)}`,
    );
  }
});

test("a sponsor link that is not an absolute http(s) URL is refused", () => {
  const sponsors = [{ campaign: "a", copy: "x", linktext: "A", url: "javascript:alert(1)" }];
  assert.throws(() => renderReport({ jobs: [job()], sponsors, now: NOW }), /sponsor link/);
});

test("http and https apply links still render", () => {
  const html = renderReport({
    jobs: [
      job({ id: "a", apply_url: "http://jobs.example.com/1" }),
      job({ id: "b", apply_url: "https://jobs.example.com/2" }),
    ],
    now: NOW,
  });
  assert.match(html, /href="http:\/\/jobs\.example\.com\/1"/);
  assert.match(html, /href="https:\/\/jobs\.example\.com\/2"/);
});

test("the search that produced a report is shown on it, escaped", () => {
  const html = renderReport({ jobs: [job()], now: NOW, query: "QA <remote> & US" });
  assert.match(html, /id="query">Search: QA &lt;remote&gt; &amp; US</);
  assert.doesNotMatch(renderReport({ jobs: [job()], now: NOW }), /id="query"/);
});

test("a row grouping several requisitions links each of them", () => {
  const html = renderReport({
    jobs: [
      job({ alternate_urls: ["https://boards.greenhouse.io/acme/jobs/2", "https://boards.greenhouse.io/acme/jobs/3"] }),
    ],
    now: NOW,
    title: "QA",
    window: "all",
  });
  assert.match(html, /Also posted/);
  assert.match(html, /href="https:\/\/boards\.greenhouse\.io\/acme\/jobs\/2"/);
  assert.match(html, /href="https:\/\/boards\.greenhouse\.io\/acme\/jobs\/3"/);
});

test("an alternate link that is not a web address is left out of the report", () => {
  const html = renderReport({
    jobs: [job({ alternate_urls: ["javascript:alert(1)"] })],
    now: NOW,
    title: "QA",
    window: "all",
  });
  assert.doesNotMatch(html, /javascript:alert/);
  assert.doesNotMatch(html, /Also posted/);
});

test("alternate links sit above the card-wide title link so they can be clicked", () => {
  const html = renderReport({
    jobs: [job({ alternate_urls: ["https://boards.greenhouse.io/acme/jobs/2"] })],
    now: NOW,
    title: "QA",
    window: "all",
  });
  assert.match(html, /\.also a \{[^}]*position: relative;[^}]*z-index: 1/);
});

// Staff review finding 16: passthrough let a string stand in for the list, and the renderer failed inside .filter.
test("an alternate_urls value that is not a list is ignored rather than crashing the render", () => {
  const html = renderReport({
    jobs: [job({ alternate_urls: "https://evil.example/x" as never })],
    now: NOW,
    title: "QA",
    window: "all",
  });
  assert.doesNotMatch(html, /Also posted/);
});

test("an alternate that is also passed as its own row is shown once, as that row", () => {
  const second = job({ id: "two", apply_url: "https://boards.greenhouse.io/acme/jobs/2", title: "Different role" });
  const html = renderReport({
    jobs: [job({ alternate_urls: [second.apply_url] }), second],
    now: NOW,
    title: "QA",
    window: "all",
  });
  assert.equal((html.match(/acme\/jobs\/2"/g) ?? []).length, 1);
});
