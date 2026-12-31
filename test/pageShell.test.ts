import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { isPageTitle, shellTitle } from "../src/enrich/page.js";
import { checkLiveness, notPostingWarning } from "../src/core/liveness.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { urlOf } from "./helpers/urlOf.js";

// Issue #81: an iCIMS link whose page was "Contact Us - Steampunk" came back from verify_jobs as a confirmed job titled "Steampunk" at "Contact Us".

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Serves one page for every request. */
function servePage(body: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    return { status: 200, ok: true, url, text: async () => body, json: async () => ({}) } as Response;
  }) as typeof fetch;
}

const page = (title: string, h1 = "", body = "") =>
  `<html><head><title>${title}</title><meta property="og:title" content="${title}"></head><body>${h1 ? `<h1>${h1}</h1>` : ""}${body}</body></html>`;

const ICIMS = "https://careers-steampunk.icims.com/jobs/1234/qa-engineer/job";

const SHELLS: Array<[string, string]> = [
  ["Contact Us - Steampunk", "Contact Us"],
  ["Sign In | Steampunk Careers", ""],
  ["Careers - Steampunk", ""],
  ["Access Denied", "Access Denied"],
  ["Page Not Found | Acme", "Page not found"],
  ["About Us – Acme", ""],
  ["Join Our Talent Community | Acme", "Join our talent community"],
  ["Privacy Policy · Acme", ""],
  ["404", ""],
];

for (const [title, h1] of SHELLS) {
  test(`"${title}" is a site page, not a posting`, () => {
    assert.equal(shellTitle(page(title, h1, "<p>Reach our team.</p>"), "QA Engineer"), title);
    assert.equal(isPageTitle(title), true);
  });
}

const JOBS = [
  "Contact Center Representative",
  "Careers Advisor - London",
  "Sign Language Interpreter",
  "Home Health Aide",
  "Help Desk Analyst | Acme",
  "Privacy Counsel - Acme",
  "Search Engine Optimization Specialist",
  "Talent Community Manager",
];

for (const title of JOBS) {
  test(`the job title "${title}" is not taken for a site page`, () => {
    assert.equal(isPageTitle(title), false);
    assert.equal(shellTitle(page(title, title.split(/ [|-] /)[0]), title), null);
  });
}

test("a job page under a generic careers title is not a site page when its heading names a job", () => {
  assert.equal(shellTitle(page("Careers | Acme", "Senior QA Engineer"), "Senior QA Engineer"), null);
  assert.equal(shellTitle(page("Careers | Acme", "Senior QA Engineer"), "Data Analyst"), null);
  assert.equal(shellTitle(page("Careers | Acme", "", "<div>Senior QA Engineer</div>"), "Senior QA Engineer"), null);
});

test("a site page that shows the job asked for is not a site page", () => {
  assert.equal(shellTitle(page("Contact Us - Acme", "", "<h2>QA Engineer</h2>"), "QA Engineer"), null);
});

test("liveness leaves a site page unconfirmed and says what the page was", async () => {
  servePage(page("Contact Us - Steampunk", "Contact Us", "<p>Reach our team.</p>"));
  const verdict = await checkLiveness(ICIMS, "Steampunk");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, true);
  assert.match(verdict.reason ?? "", /Contact Us - Steampunk/);
  assert.equal(verdict.notPosting, "Contact Us - Steampunk");
});

test("liveness leaves a site page unconfirmed when no title was supplied", async () => {
  servePage(page("Sign In | Steampunk Careers"));
  const verdict = await checkLiveness(ICIMS);
  assert.equal(verdict.blocked, true);
  assert.equal(verdict.notPosting, "Sign In | Steampunk Careers");
});

test("verify_jobs returns a Contact Us page as unconfirmed, keeps the search's title and explains why", async () => {
  servePage(page("Contact Us - Steampunk", "Contact Us", "<p>Reach our team.</p>"));
  const result = await verifyJobs({
    urls: [{ url: ICIMS, title: "QA Engineer" }],
    freshness_hours: 0,
    require_live: true,
  });
  assert.equal(result.jobs.length, 1);
  const [job] = result.jobs;
  assert.equal(job!.link_status, "unconfirmed");
  assert.equal(job!.title, "QA Engineer");
  assert.notEqual(job!.company, "Contact Us");
  assert.ok(
    result.warnings.includes(notPostingWarning([{ url: ICIMS, page: "Contact Us - Steampunk" }])),
    result.warnings.join("\n"),
  );
});

test("verify_jobs still confirms a posting whose page names the job under a generic careers title", async () => {
  servePage(page("Careers | Steampunk", "QA Engineer", "<p>Apply now</p>"));
  const result = await verifyJobs({
    urls: [{ url: ICIMS, title: "QA Engineer" }],
    freshness_hours: 0,
    require_live: true,
  });
  assert.equal(result.jobs[0]?.link_status, "confirmed");
  assert.equal(result.jobs[0]?.title, "QA Engineer");
});

const CHROME: Array<[string, string]> = [
  ["a footer link", `<p>Reach our team.</p><footer><a href="/jobs/1">QA Engineer</a></footer>`],
  ["a nav link", `<nav><ul><li><a href="/jobs/1">QA Engineer</a></li></ul></nav><p>Reach our team.</p>`],
  ["a related-jobs sidebar", `<p>Reach our team.</p><aside><h3>Related jobs</h3><h3>QA Engineer</h3></aside>`],
  ["a link in the body", `<p>Reach our team, or see <a href="/jobs/1">QA Engineer</a>.</p>`],
  ["a passing mention in the body", `<p>Questions about the QA Engineer opening? Reach our team.</p>`],
];

for (const [where, body] of CHROME) {
  test(`a Contact Us page naming the job only in ${where} is still a site page`, () => {
    assert.equal(
      shellTitle(page("Contact Us - Steampunk", "Contact Us", body), "QA Engineer"),
      "Contact Us - Steampunk",
    );
  });
}

test("a generic careers page naming the job only in its footer is still a site page", () => {
  const html = page("Careers | Acme", "", `<p>Join us.</p><footer><a href="/jobs/1">Senior QA Engineer</a></footer>`);
  assert.equal(shellTitle(html, "Senior QA Engineer"), "Careers | Acme");
});

test("a site-page title over main content whose heading is the job is that job's page", () => {
  const html = page(
    "Contact Us - Acme",
    "",
    `<nav><a href="/">Home</a></nav><main><h2>QA Engineer</h2><p>Responsibilities</p></main><footer>© Acme</footer>`,
  );
  assert.equal(shellTitle(html, "QA Engineer"), null);
});

test("liveness never confirms a Contact Us page whose footer links the job", async () => {
  servePage(page("Contact Us - Steampunk", "Contact Us", `<footer><a href="/jobs/1">QA Engineer</a></footer>`));
  const verdict = await checkLiveness(ICIMS, "QA Engineer");
  assert.equal(verdict.blocked, true);
  assert.equal(verdict.notPosting, "Contact Us - Steampunk");
});
