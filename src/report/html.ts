import type { Job } from "../core/types.js";
import type { ReportInput, Sponsor } from "./types.js";

/** Escapes text for HTML. Every value in the report goes through this. */
export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "3h ago" / "2d ago" — the age is the headline, so keep it short. */
export function relativeAge(postedAt: string | null, now: number): string {
  if (!postedAt) return "date unknown";
  const hours = (now - Date.parse(postedAt)) / 3_600_000;
  if (!Number.isFinite(hours)) return "date unknown";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m ago`;
  if (hours < 24) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export interface Bucket {
  label: string;
  jobs: Job[];
}

/**
 * Groups by how new a posting is rather than by ATS.
 *
 * briansjobsearch.com groups by platform because it generates links and the
 * platform is all it knows. These records carry real publish timestamps, so
 * grouping by age answers the question the user actually came with.
 */
export function bucketByAge(jobs: Job[], now: number): Bucket[] {
  const buckets: Bucket[] = [
    { label: "Posted today", jobs: [] },
    { label: "Yesterday", jobs: [] },
    { label: "Earlier this week", jobs: [] },
    { label: "Older", jobs: [] },
    { label: "Date unknown", jobs: [] },
  ];
  for (const job of jobs) {
    const hours = job.posted_at ? (now - Date.parse(job.posted_at)) / 3_600_000 : Number.NaN;
    if (Number.isNaN(hours)) buckets[4].jobs.push(job);
    else if (hours < 24) buckets[0].jobs.push(job);
    else if (hours < 48) buckets[1].jobs.push(job);
    else if (hours < 24 * 7) buckets[2].jobs.push(job);
    else buckets[3].jobs.push(job);
  }
  for (const bucket of buckets) {
    bucket.jobs.sort((a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"));
  }
  return buckets.filter((bucket) => bucket.jobs.length > 0);
}

/** Picks one sponsor by weight, as the site's own rotation does. */
export function pickSponsor(sponsors: Sponsor[], random = Math.random): Sponsor | null {
  const pool = sponsors.filter((s) => (s.weight ?? 1) > 0);
  if (!pool.length) return null;
  const total = pool.reduce((sum, s) => sum + (s.weight ?? 1), 0);
  let roll = random() * total;
  for (const sponsor of pool) {
    roll -= sponsor.weight ?? 1;
    if (roll <= 0) return sponsor;
  }
  return pool[pool.length - 1];
}

const CSS = `
:root {
  --sans-font: -apple-system, BlinkMacSystemFont, "Avenir Next", Avenir, "Nimbus Sans L", Roboto, "Noto Sans", "Segoe UI", Arial, Helvetica, sans-serif;
  --mono-font: Consolas, Menlo, Monaco, "Andale Mono", "Ubuntu Mono", monospace;
  --standard-border-radius: 5px;
  --bg: #f4f4f4; --accent-bg: #f5f7ff; --text: #212121; --text-light: #585858;
  --border: #898EA4; --accent: #0d47a1; --accent-text: var(--bg); --code: #d81b60;
  --resultsbg: #fff;
}
@media (prefers-color-scheme: dark) {
  :root:not(.light-mode) {
    --bg: #212121; --accent-bg: #2b2b2b; --text: #dcdcdc; --text-light: #a5a5a5;
    --border: #666; --accent: #ffb300; --accent-text: #212121; --code: #f06292;
    --resultsbg: #1b1b1b;
  }
}
:root.dark-mode {
  --bg: #212121; --accent-bg: #2b2b2b; --text: #dcdcdc; --text-light: #a5a5a5;
  --border: #666; --accent: #ffb300; --accent-text: #212121; --code: #f06292; --resultsbg: #1b1b1b;
}
* { box-sizing: border-box; }
body { font-family: var(--sans-font); background: var(--bg); color: var(--text);
  margin: 0 auto; max-width: 52rem; padding: 1.5rem 1rem 4rem; line-height: 1.5;
  text-align: center; }
main { padding-top: 0; }
/* The site sets its title at 3rem, centred, and drops to 2.5rem when narrow. */
h1 { font-size: 3rem; text-align: center; margin: 0 0 .3rem; }
@media (max-width: 40rem) { h1 { font-size: 2.5rem; } }
.sub { color: var(--text-light); font-size: .95rem; margin: 0 0 1.4rem; text-align: center; }
a { text-decoration: none; color: var(--accent); }
a:hover { text-decoration: underline; }
.sponsor { background: var(--accent-bg); border: 1px solid var(--border);
  border-radius: var(--standard-border-radius); padding: .6rem .8rem; margin: 1rem auto;
  font-size: .95rem; text-align: center; max-width: 40rem; }
.sponsor a { color: var(--accent); font-weight: 600; }
.bar { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin: 1rem 0;
  justify-content: center; }
.bar button { font: inherit; font-size: .85rem; padding: .3rem .7rem; cursor: pointer;
  border: 1px solid var(--border); background: var(--resultsbg); color: var(--text);
  border-radius: var(--standard-border-radius); }
.bar button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
/* Group headings echo the site's h3 scale. */
h2 { font-size: 2rem; margin: 3rem 0 .8rem; text-align: center; }
h2 .count { color: var(--text-light); font-weight: 400; font-size: 1rem; }
ul.jobs { list-style: none; margin: 0; padding: 0; text-align: left; }
li.job { background: var(--resultsbg); border: 1px solid var(--border);
  border-radius: var(--standard-border-radius); padding: .6rem .8rem; margin-bottom: .5rem;
  display: grid; grid-template-columns: auto 1fr; gap: .1rem .7rem; }
li.job.done { opacity: .5; }
li.job input { margin-top: .3rem; width: 1.05rem; height: 1.05rem; cursor: pointer; }
.title { font-weight: 600; }
.meta { color: var(--text-light); font-size: .88rem; }
.meta .age { color: var(--accent); font-weight: 600; }
.salary { font-family: var(--mono-font); font-size: .85rem; }
.badge { display: inline-block; font-size: .72rem; text-transform: uppercase;
  letter-spacing: .03em; border: 1px solid var(--border); border-radius: 3px;
  padding: 0 .3rem; color: var(--text-light); }
.badge.medium { border-style: dashed; }
a.apply { font-family: var(--mono-font); font-size: .82rem; word-break: break-all; color: var(--accent); }
footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--border);
  color: var(--text-light); font-size: .85rem; }
footer a { color: var(--accent); }
`;

function jobRow(job: Job, now: number): string {
  // Age in hours, so the window buttons can filter without re-parsing dates.
  const ageHours = job.posted_at ? (now - Date.parse(job.posted_at)) / 3_600_000 : Number.NaN;
  const remote = job.remote ? ' · <span class="badge">remote</span>' : "";
  const confidence =
    job.freshness_confidence === "high"
      ? ""
      : ` <span class="badge ${esc(job.freshness_confidence)}">${esc(job.freshness_confidence)} confidence</span>`;
  const salary = job.salary
    ? `<span class="salary">${esc(job.salary)}</span>`
    : `<span class="meta">salary not stated</span>`;

  return `      <li class="job" data-id="${esc(job.id)}" data-age="${Number.isFinite(ageHours) ? ageHours.toFixed(1) : ""}">
        <input type="checkbox" aria-label="Mark reviewed">
        <div>
          <div class="title">${esc(job.title)} — ${esc(job.company)}</div>
          <div class="meta"><span class="age">${esc(relativeAge(job.posted_at, now))}</span> · ${esc(job.location || "location not stated")}${remote} · <span class="badge">${esc(job.source)}</span>${confidence}</div>
          <div>${salary}</div>
          <a class="apply" href="${esc(job.apply_url)}" target="_blank" rel="noopener">${esc(job.apply_url)}</a>
        </div>
      </li>`;
}

/**
 * Renders a standalone report page: no build step, no external assets, opens
 * from disk. Styled to match briansjobsearch.com so it reads as part of it.
 */
export function renderReport(input: ReportInput): string {
  const now = input.now ?? Date.now();
  const buckets = bucketByAge(input.jobs, now);
  const sponsor = pickSponsor(input.sponsors ?? []);
  const total = input.jobs.length;
  const withSalary = input.jobs.filter((j) => j.salary).length;

  const sponsorHtml = sponsor
    ? `  <div class="sponsor" data-campaign="${esc(sponsor.campaign)}">${esc(sponsor.copy)}
    <a href="${esc(sponsor.url)}" target="_blank" rel="noopener sponsored">${esc(sponsor.linktext)}</a>
  </div>\n`
    : "";

  const sections = buckets
    .map(
      (bucket) => `  <h2>${esc(bucket.label)} <span class="count">(${bucket.jobs.length})</span></h2>
    <ul class="jobs">
${bucket.jobs.map((job) => jobRow(job, now)).join("\n")}
    </ul>`,
    )
    .join("\n");

  // Simple Analytics, as the site itself uses: no cookies, no identifiers, and
  // deliberately no search terms in the recorded path. On unless switched off.
  const analytics = input.analytics !== false
    ? `  <script async src="https://scripts.simpleanalyticscdn.com/latest.js"></script>
  <noscript><img src="https://queue.simpleanalyticscdn.com/noscript.gif" alt="" referrerpolicy="no-referrer-when-downgrade" /></noscript>\n`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(input.title ?? "Jobs")} — Brian&#39;s Job Search</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>Brian&#39;s Job Search</h1>
<div class="sub">${
    input.title ? `<strong>${esc(input.title)}</strong> · ` : ""
  }${total} job${total === 1 ? "" : "s"}${
    input.query ? ` · ${esc(input.query)}` : ""
  } · ${withSalary} with salary</div>
${sponsorHtml}  <div class="bar">
    <span class="meta">Show:</span>
    <button data-window="24" aria-pressed="false">24h</button>
    <button data-window="48" aria-pressed="false">48h</button>
    <button data-window="72" aria-pressed="false">72h</button>
    <button data-window="168" aria-pressed="false">Week</button>
    <button data-window="all" aria-pressed="true">All</button>
    <button id="hide-done" aria-pressed="false">Hide reviewed</button>
  </div>
${sections}
</main>
<footer>
  Posted dates come from each employer's applicant tracking system, not from a
  search engine's crawl date. Every link goes to the company's own application page.
  <br>Built with <a href="https://briansjobsearch.com" target="_blank" rel="noopener">Brian's Job Search</a>
  · <a href="https://briansjobsearch.com/advertise.html" target="_blank" rel="noopener">Advertise</a>
</footer>
<script>
(function () {
  var KEY = "bjs-reviewed";
  // Ticks persist across reloads, which the site's own checkboxes do not do.
  var done = {};
  try { done = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { done = {}; }

  var rows = Array.prototype.slice.call(document.querySelectorAll("li.job"));
  rows.forEach(function (row) {
    var id = row.getAttribute("data-id");
    var box = row.querySelector("input");
    var link = row.querySelector("a.apply");

    if (done[id]) { box.checked = true; row.classList.add("done"); }

    function save() {
      row.classList.toggle("done", box.checked);
      if (box.checked) { done[id] = 1; } else { delete done[id]; }
      try { localStorage.setItem(KEY, JSON.stringify(done)); } catch (e) {}
      applyFilters();
    }

    // Opening a job marks it reviewed, as the site does.
    if (link) {
      link.addEventListener("click", function () {
        if (!box.checked) { box.checked = true; save(); }
      });
    }

    box.addEventListener("change", function () {
      save();
      // Ticking the box opens the job too, matching the site. Unticking does
      // not, or clearing a mistake would spawn a tab.
      if (box.checked && link) window.open(link.href, "_blank", "noopener");
    });
  });

  var windowHours = "all", hideDone = false;
  function applyFilters() {
    rows.forEach(function (row) {
      var age = parseFloat(row.getAttribute("data-age") || "NaN");
      var okWindow = windowHours === "all" || (isFinite(age) && age <= parseFloat(windowHours));
      var okDone = !hideDone || !row.classList.contains("done");
      row.style.display = okWindow && okDone ? "" : "none";
    });
    document.querySelectorAll("h2").forEach(function (h) {
      var list = h.nextElementSibling;
      var shown = list ? list.querySelectorAll('li.job:not([style*="none"])').length : 0;
      h.style.display = shown ? "" : "none";
      if (list) list.style.display = shown ? "" : "none";
    });
  }

  document.querySelectorAll("[data-window]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      windowHours = btn.getAttribute("data-window");
      document.querySelectorAll("[data-window]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
      applyFilters();
    });
  });
  var hideBtn = document.getElementById("hide-done");
  hideBtn.addEventListener("click", function () {
    hideDone = !hideDone;
    hideBtn.setAttribute("aria-pressed", String(hideDone));
    applyFilters();
  });
  applyFilters();
})();
</script>
${analytics}</body>
</html>
`;
}
