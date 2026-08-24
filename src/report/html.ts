import type { Job } from "../core/types.js";
import { SITE_CSS } from "./siteCss.js";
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

/** The windows offered, in the order the site lists them. */
export const WINDOW_ORDER: ReportWindow[] = ["1", "4", "8", "12", "24", "48", "72", "168", "720", "all"];

/** How many of these jobs fall inside a window. */
export function countInWindow(jobs: Job[], w: ReportWindow, now: number): number {
  if (w === "all") return jobs.length;
  const hours = Number(w);
  return jobs.filter((job) => {
    if (!job.posted_at) return false;
    const age = (now - Date.parse(job.posted_at)) / 3_600_000;
    return Number.isFinite(age) && age <= hours;
  }).length;
}

/** Windows to try, in the order the site's own dropdown widens them. */
const ESCALATION: ReportWindow[] = ["24", "48", "72", "168", "720"];

/**
 * Chooses the window the report opens on: the site's 24-hour default, widened
 * until something is actually in it.
 *
 * Opening on an empty page reads as a broken tool rather than a quiet week —
 * and weeks really are quiet, since postings drop about twelvefold at
 * weekends. Widening is honest as long as the heading names the window, which
 * it does.
 */
export function pickWindow(jobs: Job[], now: number): ReportWindow {
  for (const w of ESCALATION) {
    const hours = Number(w);
    const found = jobs.some((job) => {
      if (!job.posted_at) return false;
      const age = (now - Date.parse(job.posted_at)) / 3_600_000;
      return Number.isFinite(age) && age <= hours;
    });
    if (found) return w;
  }
  // Nothing dated, or everything older than a month: show the lot.
  return "all";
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

/** Only what the site has no equivalent for: job rows and the window buttons. */
const REPORT_CSS = `
main { padding-top: 0; }
#resumeAd { max-width: 44rem; margin-left: auto; margin-right: auto; }
/* Buttons inherit the site's own styling — dark fill, inverting on hover. Only
   the selected and empty states are added. */
.bar { margin: 1rem 0; display: flex; flex-wrap: wrap; gap: .4rem; justify-content: center; }
.bar button { margin: 0; padding: 5px 10px; font-size: .8rem; }
.bar button[aria-pressed="true"] { background-color: var(--resultsbg); color: var(--text); }
.bar button[disabled] { opacity: .4; cursor: default; }
.bar button[disabled]:hover { background-color: var(--text); color: var(--resultsbg); }
.bar button .n { opacity: .8; }
ul.jobs { list-style-type: none; padding: 0; text-align: left; }
li.job { background-color: var(--resultsbg); padding: 10px; margin-bottom: 10px;
  border-radius: 4px; border: 1px solid #ddd; text-align: left;
  display: grid; grid-template-columns: auto 1fr; gap: .1rem .7rem; align-items: start; }
li.job input { width: min-content; margin: .2rem 0 0; cursor: pointer; }
.title { font-weight: 600; }
.meta { color: var(--text-light); font-size: .88rem; }
.meta .age { color: var(--accent); font-weight: 600; }
.salary { font-family: var(--mono-font); font-size: .85rem; }
.badge { display: inline-block; font-size: .72rem; text-transform: uppercase;
  letter-spacing: .03em; border: 1px solid var(--border); border-radius: 3px;
  padding: 0 .3rem; color: var(--text-light); }
.badge.medium { border-style: dashed; }
a.apply { font-family: var(--mono-font); font-size: .82rem; word-break: break-all; }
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
  // An explicit window wins; otherwise widen until the page has something on it.
  const selected: ReportWindow = input.window ?? pickWindow(input.jobs, now);
  // Newest first; the window buttons hide the rest client-side.
  const jobs = [...input.jobs].sort(
    (a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"),
  );
  const sponsor = pickSponsor(input.sponsors ?? []);
  const total = input.jobs.length;
  const withSalary = input.jobs.filter((j) => j.salary).length;

  const sponsorHtml = sponsor
    ? `  <p class="notice" id="resumeAd" data-campaign="${esc(sponsor.campaign)}">${esc(sponsor.copy)} <a href="${esc(sponsor.url)}" target="_blank" rel="noopener noreferrer sponsored">${esc(sponsor.linktext)}</a></p>
  <hr>\n`
    : "";

  // One heading, in the site's shape: "<search> - <selected window>".
  // The site builds these headings as h3 — its own h2 rule forces left-align.
  const sections = `  <h3><span id="section-theme">${esc(input.title ?? "Jobs")}</span> - <span id="section-window">${esc(windowLabel(selected))}</span></h3>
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
<style>${SITE_CSS}${REPORT_CSS}</style>
</head>
<body>
<main>
<h1>Brian&#39;s Job Search</h1>
${sponsorHtml}  <div class="bar">
${WINDOW_ORDER.map(
      (w) =>
        `    <button data-window="${w}" data-label="${esc(windowLabel(w))}" aria-pressed="${w === selected}"${
          countInWindow(jobs, w, now) === 0 ? " disabled" : ""
        }>${esc(windowLabel(w))} <span class="n">(${countInWindow(jobs, w, now)})</span></button>`,
    ).join("\n")}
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

  }

  document.querySelectorAll("[data-window]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (btn.hasAttribute("disabled")) return;
      windowHours = btn.getAttribute("data-window");
      document.getElementById("section-window").textContent = btn.getAttribute("data-label");
      document.querySelectorAll("[data-window]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
      applyFilters();
    });
  });
  applyFilters();
})();
</script>
${analytics}</body>
</html>
`;
}
