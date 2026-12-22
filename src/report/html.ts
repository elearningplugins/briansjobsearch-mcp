import type { Job } from "../core/types.js";
import { normalizeUrl } from "../core/normalize.js";
import { SITE_CSS } from "./siteCss.js";
import { isDayOnly } from "../core/isoDate.js";
import { ageInHours, postedMoment } from "../core/freshness.js";
import type { ReportInput, ReportWindow, Sponsor } from "./types.js";
import { locationLabel, parseLocation } from "../core/location.js";

/** Escapes text for HTML. Every value in the report goes through this. */
export function esc(value: unknown): string {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- esc takes whatever a template hands it; an object renders as [object Object] rather than throwing
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "3h ago" / "2d ago" — the age is the headline, so keep it short. */
export function relativeAge(postedAt: string | null, now: number, estimated = false): string {
  if (!postedAt) return "date unknown";
  const hours = (now - postedMoment(postedAt)) / 3_600_000;
  if (!Number.isFinite(hours)) return "date unknown";
  // A date with no time supports an age in days and nothing finer, and so does an estimate from a relative age ("Posted Today"), whose time is only when it was read.
  if (isDayOnly(postedAt) || estimated) {
    const days = Math.floor(hours / 24);
    return days < 1 ? "today" : days === 1 ? "yesterday" : `${days}d ago`;
  }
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
  older1month: "Older than 1 month",
  older3months: "Older than 3 months",
  older6months: "Older than 6 months",
};

/**
 * The "older than" ranges, in hours. These select postings *at least* this old
 * — the opposite test from every other window. A long-open role can be worth
 * finding: either the search has stalled, or nobody is really hiring for it.
 */
export const OLDER_THAN_HOURS: Partial<Record<ReportWindow, number>> = {
  older1month: 24 * 30,
  older3months: 24 * 90,
  older6months: 24 * 180,
};

export function windowLabel(w: ReportWindow): string {
  return WINDOW_LABELS[w] ?? "All";
}

/**
 * The windows offered, in the order the site's own time filter lists them —
 * All first, then narrowest to widest.
 */
export const WINDOW_ORDER: ReportWindow[] = [
  "all",
  "1",
  "4",
  "8",
  "12",
  "24",
  "48",
  "72",
  "168",
  "720",
  "older1month",
  "older3months",
  "older6months",
];

/**
 * Snaps a requested window onto one the page actually offers.
 *
 * The site has ten fixed ranges, and a caller who asks for anything else —
 * `336` for a fortnight, say — used to get a page where *no* option was
 * selected, so the browser fell back to whichever came first. That silently
 * showed a different set of jobs than the one asked for, and looked deliberate.
 *
 * A request between two ranges widens to the next one up rather than down: a
 * fortnight's results shown under "Past Month" are all present and merely
 * labelled generously, while under "Past Week" half of them would vanish.
 */
export function snapWindow(requested: string | undefined): ReportWindow | undefined {
  if (!requested) return undefined;
  if ((WINDOW_ORDER as string[]).includes(requested)) return requested as ReportWindow;

  const hours = Number(requested);
  if (!Number.isFinite(hours) || hours <= 0) return undefined;

  const numeric = WINDOW_ORDER.filter((w) => /^\d+$/.test(w))
    .map(Number)
    .sort((a, b) => a - b);
  const wider = numeric.find((n) => n >= hours);
  // Wider than every range the page offers: "all" is the only honest answer.
  return (wider === undefined ? "all" : String(wider)) as ReportWindow;
}

export { ageInHours };

/** How many of these jobs fall inside a window. */
export function countInWindow(jobs: Job[], w: ReportWindow, now: number): number {
  if (w === "all") return jobs.length;
  const olderThan = OLDER_THAN_HOURS[w];
  const hours = olderThan ?? Number(w);

  return jobs.filter((job) => {
    if (!job.posted_at) return false;
    const age = ageInHours(job.posted_at, now);
    if (!Number.isFinite(age)) return false;
    return olderThan ? age >= hours : age <= hours;
  }).length;
}

/**
 * Windows to try, narrowest first. Only the "past" ranges — an "older than"
 * range would be an odd thing to open on when someone asked for new jobs.
 */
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
      const age = ageInHours(job.posted_at, now);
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
/* The picker keeps the site's own select styling — body-size text, 10px
   padding, its drawn arrow. Only the width and weight need correcting, since
   the site's selects are full-width and this one sits inside a heading. */
details.undated { margin-top: 2rem; text-align: left; }
details.undated > summary { cursor: pointer; font-size: 1.15rem; font-weight: 600;
  text-align: center; margin-bottom: .5rem; }
details.undated > p { text-align: center; margin: 0 0 1rem; }
h3 select { font-weight: normal; vertical-align: middle; cursor: pointer;
  /* The site's selects inherit body size (1.15rem); inheriting here would take
     the heading's 2rem instead. Its time filter renders 204px wide, so match
     that rather than sizing to whichever label happens to be selected. */
  font-size: 1.15rem; width: 204px; }
ul.jobs { list-style-type: none; padding: 0; text-align: left; }
li.job { position: relative; background-color: var(--resultsbg); border: 1px solid var(--border);
  border-radius: var(--standard-border-radius); padding: 14px 16px; margin-bottom: 10px;
  display: grid; grid-template-columns: auto 1fr auto; gap: 0 14px; align-items: start; }
/* The checkbox sits above the stretched link so it stays clickable. */
li.job input { width: min-content; margin: 2px 0 0; cursor: pointer; position: relative; z-index: 1; }
/* The site's stylesheet fills every checkbox with the text colour, so an unticked box read as ticked; only a ticked one is filled here. */
li.job input[type=checkbox] { background-color: var(--resultsbg); border: 1px solid var(--text); }
li.job input[type=checkbox]:checked { background-color: var(--text); }
.job-main { min-width: 0; }
/* The title link covers the whole card, so anywhere on the row opens the job. */
/* The job title is the only link, so it is the only thing that reads as one —
   the site's own link colour, matching its ATS lists. */
a.title { font-weight: 600; color: var(--linktext); display: inline-block; margin-bottom: 2px; }
a.title::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
a.title:hover { text-decoration: underline; }
.meta { color: var(--text-light); font-size: .85rem; overflow-wrap: anywhere; }
/* Long unbroken names and titles wrap inside the card instead of running past a phone's edge. */
a.title, .snippet { overflow-wrap: anywhere; }
/* Alternate requisition links sit above the stretched title link, like the checkbox, so each opens its own posting. */
.also a { position: relative; z-index: 1; color: var(--linktext); }
.meta .company { color: var(--text); font-weight: 600; }
.meta .age { color: var(--text-light); }
.tag-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tag-row:not(:empty) { margin-top: 8px; }
.badge { font-size: .68rem; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
  color: var(--text-light); background: var(--accent-bg); border-radius: 4px; padding: 2px 7px; }
.badge.medium { background: none; border: 1px dashed var(--border); color: var(--text-light); }
.badge.engagement { background: #FBEEDC; color: #8A4B08; }
.badge.hybrid { background: #E3EDFB; color: #1B4B8F; }
@media (prefers-color-scheme: dark) {
  .badge.engagement { background: #33240F; color: #F0B462; }
  .badge.hybrid { background: #16283F; color: #7FB0EE; }
}
.job-side { display: flex; flex-direction: column; align-items: flex-end; justify-content: space-between;
  height: 100%; gap: 12px; text-align: right; }
.salary { font-weight: 700; white-space: nowrap; }
/* Nothing here reacts to hover: the title's underline is the only signal. */
.view { font-size: .8rem; font-weight: 600; color: var(--text-light); white-space: nowrap; }
@media (max-width: 560px) {
  li.job { grid-template-columns: auto 1fr; grid-template-areas: "box main" "side side"; }
  li.job input { grid-area: box; }
  .job-main { grid-area: main; }
  .job-side { grid-area: side; flex-direction: row; flex-wrap: wrap; align-items: center; height: auto;
    margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); min-width: 0; }
  /* On a phone the pay may wrap, so a long range stacks above the link rather than pushing it off screen. */
  .salary { white-space: normal; overflow-wrap: anywhere; text-align: left; min-width: 0; }
}
.snippet {
  margin: .35rem 0 .1rem;
  font-size: .86rem;
  line-height: 1.45;
  color: var(--muted);
  max-width: 68ch;
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;

/** Roughly two lines of the posting: enough to tell two similar cards apart. */
const SNIPPET_MAX = 220;

function trimSnippet(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= SNIPPET_MAX) return clean;
  // Cut on a word so the tail does not end mid-token.
  const cut = clean.slice(0, SNIPPET_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > SNIPPET_MAX * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}\u2026`;
}

/**
 * Contract, temporary or internship, where the title says so.
 *
 * Read from the title only. The body of a posting discusses employment type in
 * passing constantly ("you will work with contractors"), and a badge that is
 * wrong is worse than one that is missing.
 */
export function engagementLabel(title: string): string | null {
  const t = ` ${title.toLowerCase()} `;
  if (/\b(intern|internship)\b/.test(t)) return "internship";
  if (/\b(contract|contractor|contract-to-hire|c2h)\b/.test(t)) return "contract";
  if (/\b(temporary|temp|seasonal)\b/.test(t)) return "temporary";
  if (/\bpart[- ]time\b/.test(t)) return "part time";
  return null;
}

function jobRow(job: Job, now: number): string {
  // Age in hours, so the window buttons can filter without re-parsing dates.
  const ageHours = job.posted_at ? ageInHours(job.posted_at, now) : Number.NaN;
  // "hybrid" sits beside "remote" and reads the same way, because it answers
  // the same question. It is only ever shown where the platform stated it —
  // never guessed from a location — so a card carrying it can be trusted.
  // The location line prints "Remote ·" whenever the location text says so, so
  // the badge reads the same text. Otherwise one card could say Remote beside
  // the company and carry no remote badge, which is what BlueAlly's Network
  // Automation Engineer did.
  const saysRemote = job.remote || job.workplace === "remote" || parseLocation(job.location).remote;
  const arrangement =
    job.workplace === "hybrid"
      ? '<span class="badge hybrid">hybrid</span>'
      : saysRemote
        ? '<span class="badge">remote</span>'
        : "";
  // Contract, temporary and internship postings sit in the same list as
  // permanent roles and read identically until you open them. The employer
  // almost always says which in the title, so it is worth surfacing: applying
  // to a 5-month contract thinking it is a staff job wastes everybody's time.
  const engagement = engagementLabel(job.title);
  const engagementBadge = engagement ? `<span class="badge engagement">${esc(engagement)}</span>` : "";
  // Only a missing date earns a badge. "dated to the day" marked the ordinary
  // case — most platforms publish a day, not a minute — so it appeared on a
  // large share of the cards while telling the reader nothing they would act
  // on: a day's imprecision does not change whether the job is worth opening.
  // "low confidence" told a reader nothing either. Those are the platforms
  // that publish no date at all, so the honest label is that the date is
  // unknown — not that we are unsure about one.
  const confidence =
    job.freshness_confidence === "low" && job.posted_at
      ? '<span class="badge medium" title="An estimate: the platform gave only a relative age, and its own posting date could not be read. It can be a day off.">date estimated</span>'
      : job.freshness_confidence === "low"
        ? '<span class="badge medium" title="This platform publishes no posting date. The role is real; its age is unknown.">date unknown</span>'
        : "";
  // Only a link a check could not confirm is marked; one no check ran on was on the employer's open list when it was read, so it carries no badge.
  const link =
    job.link_status === "unconfirmed"
      ? '<span class="badge medium" title="The link could not be confirmed: the host refused the check, or it redirected to a page that shows the title but not this posting. The posting may still be open.">link unconfirmed</span>'
      : "";
  const salary = job.salary
    ? `<span class="salary">${esc(job.salary)}</span>`
    : // "Not stated" claimed too much: a cancelled sweep never checked pay on most of its jobs.
      `<span class="meta">no salary found</span>`;
  // Two openings at one company can share a title, a location and a date and
  // still be entirely different jobs — a Java/Selenium role and a
  // Playwright/TypeScript role both called "Senior SDET". Without a line of the
  // posting itself the card cannot tell them apart, and the reader reads them
  // as a duplicate.
  const snippet = job.snippet && job.snippet.trim() ? `<p class="snippet">${esc(trimSnippet(job.snippet))}</p>` : "";

  // Other requisitions grouped under this label, each still reachable; anything but a web address is dropped.
  // Checked here as well as in the schema: CLI JSON piped in has passed no schema, and a string in place of the list used to crash the render.
  const alternates = (Array.isArray(job.alternate_urls) ? job.alternate_urls : []).filter(isWebUrl);
  const also = alternates.length
    ? `<div class="meta also">Also posted: ${alternates.map((url, i) => `<a href="${esc(url)}" target="_blank" rel="noopener">posting ${i + 2}</a>`).join(", ")}</div>`
    : "";

  // A job passed without an id is keyed by its link, so two of them never share one reviewed tick.
  return `      <li class="job" data-id="${esc(job.id || job.apply_url)}" data-age="${Number.isFinite(ageHours) ? String(ageHours) : ""}">
        <input type="checkbox" aria-label="Mark reviewed">
        <div class="job-main">
          <a class="title" href="${esc(job.apply_url)}" target="_blank" rel="noopener">${esc(job.title)}</a>
          <div class="meta"><span class="company">${esc(job.company || "Employer not named")}</span> · ${esc(locationLabel(job.location, job.remote) || "location not stated")} · <span class="age">${esc(relativeAge(job.posted_at, now, job.freshness_confidence === "low"))}</span></div>
          ${snippet}
          ${also}
          <div class="tag-row">${arrangement}${engagementBadge}${confidence}${link}</div>
        </div>
        <div class="job-side">
          ${salary}
          <span class="view">View job <span class="arrow">&rarr;</span></span>
        </div>
      </li>`;
}

/** One sentence on links that were refused a check or never checked, or nothing when every link was confirmed or carries no status. */
/** True for every job whose link lacks an explicit confirmation, the one rule both the cards and the summary count by. */
/** Counts exactly the cards marked "link unconfirmed", so the summary and the badges agree. */
function linkNote(jobs: ReportInput["jobs"]): string {
  const unsure = jobs.filter((job) => job.link_status === "unconfirmed").length;
  if (!unsure) return "";
  const has = unsure === 1 ? "has a link that" : "have links that";
  return `${unsure} of the ${jobs.length} postings ${has} could not be confirmed live: the host refused the check, or a redirect showed only the title. They are marked below.`;
}

/** Drops any alternate that is already a row of its own, so no link appears twice; rows are shown as passed, grouping having happened where each link was checked. */
function presentable(jobs: Job[]): Job[] {
  const rows = new Set(jobs.map((job) => normalizeUrl(job.apply_url)));
  return jobs.map((job) => {
    if (!Array.isArray(job.alternate_urls)) return job;
    const kept = job.alternate_urls.filter((url) => typeof url === "string" && !rows.has(normalizeUrl(url)));
    if (kept.length === job.alternate_urls.length) return job;
    const { alternate_urls: _dropped, ...rest } = job;
    return kept.length ? { ...rest, alternate_urls: kept } : rest;
  });
}

/** True for an absolute http(s) URL, the only kind of link a report may open. */
function isWebUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** Refuses any apply or sponsor link that is not absolute http(s): escaping stops markup, not a javascript: or file: link. */
function assertWebLinks(input: ReportInput): void {
  const bad = input.jobs.filter((job) => !isWebUrl(job.apply_url));
  if (bad.length) {
    const named = bad.slice(0, 3).map((job) => `"${job.title}" (${JSON.stringify(job.apply_url)})`);
    throw new Error(`Every apply link must be an absolute http(s) URL; ${bad.length} is not: ${named.join(", ")}`);
  }
  const sponsor = (input.sponsors ?? []).find((s) => !isWebUrl(s.url));
  if (sponsor) throw new Error(`The sponsor link for ${sponsor.campaign} must be an absolute http(s) URL`);
}

/**
 * Renders a standalone report page: no build step, no external assets, opens
 * from disk. Styled to match briansjobsearch.com so it reads as part of it.
 */
export function renderReport(raw: ReportInput): string {
  const input = { ...raw, jobs: presentable(raw.jobs) };
  assertWebLinks(input);
  const now = input.now ?? Date.now();
  // An explicit window wins; otherwise widen until the page has something on it.
  const selected: ReportWindow = snapWindow(input.window) ?? pickWindow(input.jobs, now);
  // Newest first; the window buttons hide the rest client-side.
  const dated = input.jobs
    .filter((job) => job.posted_at)
    .sort((a, b) => Date.parse(b.posted_at ?? "0") - Date.parse(a.posted_at ?? "0"));
  // Postings whose platform publishes no date sit apart: they cannot honestly
  // join a "past 24 hours" list, but they are still real openings.
  const undated = input.jobs.filter((job) => !job.posted_at);
  const jobs = dated;
  const sponsor = pickSponsor(input.sponsors ?? []);

  const sponsorHtml = sponsor
    ? `  <p class="notice" id="resumeAd" data-campaign="${esc(sponsor.campaign)}">${esc(sponsor.copy)} <a href="${esc(sponsor.url)}" target="_blank" rel="noopener noreferrer sponsored">${esc(sponsor.linktext)}</a></p>
  <hr>\n`
    : "";

  const coverage = [input.coverage_note, linkNote(input.jobs)].filter(Boolean).join(" ");
  const coverageHtml = coverage ? `  <p class="notice" id="coverage">${esc(coverage)}</p>\n  <hr>\n` : "";
  // Accepted for years and never shown: the search that produced the page is context a reader returning to the file needs.
  const queryHtml = input.query?.trim() ? `  <p class="meta" id="query">Search: ${esc(input.query.trim())}</p>\n` : "";

  // One heading, in the site's shape: "<search> - <selected window>".
  // The site builds these headings as h3 — its own h2 rule forces left-align.
  const sections = `  <h3><span id="section-theme">${esc(input.title ?? "Jobs")}</span> -
    <select id="timeFilter" aria-label="Time range">
${WINDOW_ORDER.map((w) => {
  const n = countInWindow(jobs, w, now);
  // Undated postings sit in their own section below, so "All" says it counts only the dated ones.
  const label = w === "all" && undated.length ? "All dated" : windowLabel(w);
  return `      <option value="${w}"${w === selected ? " selected" : ""}${n === 0 ? " disabled" : ""}>${esc(label)} (${n})</option>`;
}).join("\n")}
    </select></h3>
    <ul class="jobs">
${jobs.map((job) => jobRow(job, now)).join("\n")}
    </ul>${
      undated.length
        ? `
  <details class="undated">
    <summary>No date found (${undated.length})</summary>
    <p class="meta">These platforms do not publish a posting date. The jobs are real; how new they are is unknown.</p>
    <ul class="jobs">
${undated.map((job) => jobRow(job, now)).join("\n")}
    </ul>
  </details>`
        : ""
    }`;

  // Simple Analytics, as the site itself uses: no cookies, no identifiers, and
  // deliberately no search terms in the recorded path. On unless switched off.
  //
  // data-hostname is required here: the page is opened from disk, so there is
  // no hostname to infer and the script logs "Set hostname on ." without it.
  // The noscript pixel is omitted deliberately — a file:// page is a unique
  // origin, so the browser blocks that request and reports it as an error.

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
${queryHtml}${coverageHtml}${sponsorHtml}${sections}
</main>
<footer>
  <p>Methodology from <a href="https://briansjobsearch.com" target="_blank" rel="noopener">Brian&#39;s Job Search</a></p>
  Created by <a href="https://www.linkedin.com/posts/brianbatt_jobsearch-activity-7432771497389121536-Zt2q" target="_blank" rel="noopener">Brian Batt</a> - Copyright 2024-2026
  <p>Find more jobs at <a href="https://remoterocketship.com/?ref=briansjobsearch" target="_blank" rel="noopener">Remote Rocketship</a> 🚀 | Check out the <a href="https://briansjobsearch.beehiiv.com/" target="_blank" rel="noopener">newsletter</a></p>
  <p><a href="https://briansjobsearch.com" target="_blank" rel="noopener">Brian&#39;s Job Search</a> | <a href="https://briansjobsearch.com/advertise.html" target="_blank" rel="noopener">Advertise</a></p>
</footer>
<script>
(function () {
  // ?mode=dark / ?mode=light forces the theme, overriding the OS setting, as
  // the site does. Runs first so the page never flashes the wrong colours.
  var mode = new URLSearchParams(location.search).get("mode");
  if (mode === "dark") { document.documentElement.classList.add("dark-mode"); }
  else if (mode === "light") { document.documentElement.classList.add("light-mode"); }

  // Ticks are scoped to this report. Every file:// page shares one origin, so a
  // single key would carry marks from an earlier report into a new one. The
  // generation stamp is baked in, so reopening this same file keeps its ticks
  // while a freshly generated report starts clean.
  var KEY = "bjs-reviewed:${now}";
  // Ticks persist across reloads, which the site's own checkboxes do not do.
  var done = {};
  try {
    done = JSON.parse(localStorage.getItem(KEY) || "{}");
    // Keep only the most recent reports' marks, so the store cannot grow forever.
    var keys = Object.keys(localStorage).filter(function (k) { return k.indexOf("bjs-reviewed:") === 0; });
    keys.sort().slice(0, Math.max(0, keys.length - 20)).forEach(function (k) { localStorage.removeItem(k); });
  } catch (e) { done = {}; }

  var rows = Array.prototype.slice.call(document.querySelectorAll("li.job"));
  rows.forEach(function (row) {
    var id = row.getAttribute("data-id");
    var box = row.querySelector("input");
    var link = row.querySelector("a.title");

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
  // "Older than" ranges test the other way round.
  var OLDER = { older1month: ${24 * 30}, older3months: ${24 * 90}, older6months: ${24 * 180} };

  function applyFilters() {
    rows.forEach(function (row) {
      var age = parseFloat(row.getAttribute("data-age") || "NaN");
      // Undated rows live in their own section and answer to no time window; hiding them left that section empty.
      if (!isFinite(age)) { row.style.display = ""; return; }
      var okWindow;
      if (windowHours === "all") okWindow = true;
      else if (OLDER[windowHours]) okWindow = isFinite(age) && age >= OLDER[windowHours];
      else okWindow = isFinite(age) && age <= parseFloat(windowHours);
      row.style.display = okWindow ? "" : "none";
    });

  }

  var picker = document.getElementById("timeFilter");
  picker.addEventListener("change", function () {
    windowHours = picker.value;
    applyFilters();
  });
  applyFilters();
})();
</script>
</body>
</html>
`;
}
