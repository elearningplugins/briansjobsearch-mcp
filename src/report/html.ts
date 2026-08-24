import type { Job } from "../core/types.js";
import type { ReportInput, ReportWindow, Sponsor } from "./types.js";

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

/** The site's own wording for each window, so the heading reads the same. */
export const WINDOW_LABELS: Record<ReportWindow, string> = {
  "1": "Past Hour",
  "4": "Past 4 Hours",
  "8": "Past 8 Hours",
  "12": "Past 12 Hours",
  "24": "Past 24 Hours",
  "48": "Past 48 Hours",
  "72": "Past 72 Hours",
  "168": "Past Week",
  "720": "Past Month",
  all: "All",
};

export function windowLabel(w: ReportWindow): string {
  return WINDOW_LABELS[w] ?? "All";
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
h1 { font-size: 3rem; text-align: center; margin: 0 0 1rem; }
@media (max-width: 40rem) { h1 { font-size: 2.5rem; } }
a { text-decoration: none; color: var(--accent); }
a:hover { text-decoration: underline; }
.sponsor { background: var(--accent-bg); border: 1px solid var(--border);
  border-radius: var(--standard-border-radius); padding: .6rem .8rem; margin: 1rem auto;
  font-size: .95rem; text-align: center; max-width: 40rem; }
.sponsor a { color: var(--accent); font-weight: 600; }
.bar { margin: 1rem 0; text-align: center; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap; }
/* Group headings echo the site's h3 scale. */
h2 { font-size: 2rem; margin: 3rem 0 .8rem; text-align: center; }
h2 .count { color: var(--text-light); font-weight: 400; font-size: 1rem; }
ul.jobs { list-style: none; margin: 0; padding: 0; text-align: left; }
li.job { background: var(--resultsbg); border: 1px solid var(--border);
  border-radius: var(--standard-border-radius); padding: .6rem .8rem; margin-bottom: .5rem;
  display: grid; grid-template-columns: auto 1fr; gap: .1rem .7rem;
  /* Without this the checkbox stretches to the full row height. */
  align-items: start; }
/* Checkbox styling lifted from briansjobsearch.com so the tick is identical. */
input, progress, select, textarea {
  appearance: none; -webkit-appearance: none; -moz-appearance: none;
}
input, select {
  font-size: inherit; font-family: inherit; padding: .5rem;
  border-radius: var(--standard-border-radius); box-shadow: none; max-width: 100%;
  color: var(--text); background-color: var(--resultsbg); border: 1px solid var(--border);
}
select:not([multiple]) {
  background-image: linear-gradient(45deg, transparent 49%, var(--text) 51%),
                    linear-gradient(135deg, var(--text) 51%, transparent 49%);
  background-position: calc(100% - 15px), calc(100% - 10px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  padding-inline-end: 25px;
}
input[type=checkbox] {
  vertical-align: middle; position: relative; width: min-content;
  background-color: var(--text);
}
input[type=checkbox]:checked { background-color: var(--text); }
input[type=checkbox]:checked::after {
  content: " "; width: .18em; height: .32em; border-radius: 0; position: absolute;
  top: .05em; left: .17em; background-color: transparent;
  border-right: solid var(--bg) .08em; border-bottom: solid var(--bg) .08em;
  font-size: 1.8em; transform: rotate(45deg);
}
li.job input { margin-top: .2rem; cursor: pointer; }
.title { font-weight: 600; }
.meta { color: var(--text-light); font-size: .88rem; }
.meta .age { color: var(--accent); font-weight: 600; }
.salary { font-family: var(--mono-font); font-size: .85rem; }
.badge { display: inline-block; font-size: .72rem; text-transform: uppercase;
  letter-spacing: .03em; border: 1px solid var(--border); border-radius: 3px;
  padding: 0 .3rem; color: var(--text-light); }
.badge.medium { border-style: dashed; }
a.apply { font-family: var(--mono-font); font-size: .82rem; word-break: break-all; color: var(--accent); }
footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--border);
  color: var(--text-light); font-size: .9rem; text-align: center; }
footer p { margin: .5rem 0; }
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
  const selected: ReportWindow = input.window ?? "24";
  // Newest first; the window buttons hide the rest client-side.
  const jobs = [...input.jobs].sort(
    (a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"),
  );
  const sponsor = pickSponsor(input.sponsors ?? []);
  const total = input.jobs.length;
  const withSalary = input.jobs.filter((j) => j.salary).length;

  const sponsorHtml = sponsor
    ? `  <div class="sponsor" data-campaign="${esc(sponsor.campaign)}">${esc(sponsor.copy)}
    <a href="${esc(sponsor.url)}" target="_blank" rel="noopener sponsored">${esc(sponsor.linktext)}</a>
  </div>\n`
    : "";

  // One heading, in the site's shape: "<search> - <selected window>".
  const sections = `  <h2><span id="section-theme">${esc(input.title ?? "Jobs")}</span> - <span id="section-window">${esc(windowLabel(selected))}</span> <span class="count" id="section-count"></span></h2>
    <ul class="jobs">
${jobs.map((job) => jobRow(job, now)).join("\n")}
    </ul>`;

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
${sponsorHtml}  <div class="bar">
    <label for="timeFilter" class="visually-hidden">Time Filter</label>
    <select id="timeFilter">
${(["all", "1", "4", "8", "12", "24", "48", "72", "168", "720"] as ReportWindow[])
      .map(
        (w) =>
          `      <option value="${w}"${w === selected ? " selected" : ""}>${esc(windowLabel(w))}</option>`,
      )
      .join("\n")}
    </select>
  </div>
${sections}
</main>
<footer>
  Created by <a href="https://www.linkedin.com/posts/brianbatt_jobsearch-activity-7432771497389121536-Zt2q" target="_blank" rel="noopener">Brian Batt</a> - Copyright 2024-2026
  <p>Find more jobs at <a href="https://remoterocketship.com/?ref=briansjobsearch" target="_blank" rel="noopener">Remote Rocketship</a> 🚀 | Check out the <a href="https://briansjobsearch.beehiiv.com/" target="_blank" rel="noopener">newsletter</a></p>
  <p><a href="https://briansjobsearch.com" target="_blank" rel="noopener">Brian&#39;s Job Search</a> | <a href="https://briansjobsearch.com/advertise.html" target="_blank" rel="noopener">Advertise</a></p>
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

    if (done[id]) { box.checked = true; }

    function save() {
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

  var windowHours = ${JSON.stringify(selected)};
  function applyFilters() {
    rows.forEach(function (row) {
      var age = parseFloat(row.getAttribute("data-age") || "NaN");
      var okWindow = windowHours === "all" || (isFinite(age) && age <= parseFloat(windowHours));
      row.style.display = okWindow ? "" : "none";
    });
    var shown = rows.filter(function (r) { return r.style.display !== "none"; }).length;
    document.getElementById("section-count").textContent = "(" + shown + ")";
  }

  var select = document.getElementById("timeFilter");
  select.addEventListener("change", function () {
    windowHours = select.value;
    document.getElementById("section-window").textContent =
      select.options[select.selectedIndex].textContent;
    applyFilters();
  });
  applyFilters();
})();
</script>
${analytics}</body>
</html>
`;
}
