import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { MAX_FOLLOWED_PAGES, expandCareerPage, jobLinksIn, jobsFromCareerPage } from "../src/core/careerPage.js";
import { parseJobPostingsJsonLd } from "../src/enrich/page.js";

/** A careers listing page, the way employers actually publish one. */
function page(postings: Array<Record<string, unknown>>): string {
  return `<html><head><script type="application/ld+json">${JSON.stringify(
    postings.length === 1 ? postings[0] : postings,
  )}</script></head><body>careers</body></html>`;
}

const QA_POSTING = {
  "@context": "https://schema.org",
  "@type": "JobPosting",
  title: "QA Engineer",
  datePosted: "2026-08-26T09:00:00Z",
  hiringOrganization: { name: "Acme Corp" },
  jobLocation: { "@type": "Place", address: { addressLocality: "Berlin", addressCountry: "DE" } },
  url: "https://acme.com/careers/qa-engineer",
  description: "<p>Own our test automation.</p>",
};

// ---------------------------------------------------------------------------
// Reading every posting on a page, not just the first
// ---------------------------------------------------------------------------

test("a listing page yields every posting it carries", () => {
  // The existing reader returns the first node, because it was written for a
  // single job page. A careers page carries the whole board.
  const html = page([QA_POSTING, { ...QA_POSTING, title: "SDET" }, { ...QA_POSTING, title: "Data Engineer" }]);
  assert.deepEqual(
    parseJobPostingsJsonLd(html).map((p) => p.title),
    ["QA Engineer", "SDET", "Data Engineer"],
  );
});

test("postings split across several script blocks are all found", () => {
  const html = `<html>
    <script type="application/ld+json">${JSON.stringify(QA_POSTING)}</script>
    <script type="application/ld+json">${JSON.stringify({ ...QA_POSTING, title: "SDET" })}</script>
  </html>`;
  assert.equal(parseJobPostingsJsonLd(html).length, 2);
});

test("a graph wrapper and a list wrapper are both unwrapped", () => {
  const graph = `<script type="application/ld+json">${JSON.stringify({ "@graph": [QA_POSTING, { "@type": "Organization", name: "Acme" }] })}</script>`;
  assert.deepEqual(
    parseJobPostingsJsonLd(graph).map((p) => p.title),
    ["QA Engineer"],
  );
  const list = `<script type="application/ld+json">${JSON.stringify({
    "@type": "ItemList",
    itemListElement: [{ "@type": "ListItem", item: QA_POSTING }],
  })}</script>`;
  assert.deepEqual(
    parseJobPostingsJsonLd(list).map((p) => p.title),
    ["QA Engineer"],
  );
});

test("anything that is not a JobPosting is ignored", () => {
  const html = `<script type="application/ld+json">${JSON.stringify([
    { "@type": "Organization", name: "Acme" },
    { "@type": "BreadcrumbList" },
    QA_POSTING,
  ])}</script>`;
  assert.deepEqual(
    parseJobPostingsJsonLd(html).map((p) => p.title),
    ["QA Engineer"],
  );
});

test("one malformed block does not cost the postings in the others", () => {
  const html = `<script type="application/ld+json">{ broken</script>
    <script type="application/ld+json">${JSON.stringify(QA_POSTING)}</script>`;
  assert.equal(parseJobPostingsJsonLd(html).length, 1);
});

// ---------------------------------------------------------------------------
// Turning them into jobs
// ---------------------------------------------------------------------------

test("a posting becomes a job with the date the employer published", () => {
  const [job] = jobsFromCareerPage(page([QA_POSTING]), "https://acme.com/careers");
  assert.equal(job!.title, "QA Engineer");
  assert.equal(job!.company, "Acme Corp");
  assert.equal(job!.posted_at, "2026-08-26T09:00:00.000Z");
  // schema.org datePosted is the employer's own statement, not a crawl date.
  assert.equal(job!.freshness_confidence, "high");
  assert.equal(job!.apply_url, "https://acme.com/careers/qa-engineer");
  assert.ok(job!.location.includes("Berlin"));
});

test("a posting with no url of its own falls back to the page it was found on", () => {
  const { url, ...noUrl } = QA_POSTING as Record<string, unknown>;
  const [job] = jobsFromCareerPage(page([noUrl]), "https://acme.com/careers");
  assert.equal(job!.apply_url, "https://acme.com/careers");
});

test("a relative posting url is resolved against the page", () => {
  const [job] = jobsFromCareerPage(page([{ ...QA_POSTING, url: "/careers/qa" }]), "https://acme.com/jobs/list");
  assert.equal(job!.apply_url, "https://acme.com/careers/qa");
});

test("an undated posting is returned undated rather than dropped", () => {
  const { datePosted, ...undated } = QA_POSTING as Record<string, unknown>;
  const [job] = jobsFromCareerPage(page([undated]), "https://acme.com/careers");
  assert.equal(job!.posted_at, null);
  assert.equal(job!.freshness_confidence, "low");
});

test("a remote posting is marked remote from the field that says so", () => {
  const [job] = jobsFromCareerPage(page([{ ...QA_POSTING, jobLocationType: "TELECOMMUTE" }]), "https://acme.com/c");
  assert.equal(job!.remote, true);
});

test("hybrid and onsite career postings do not retain a conflicting remote flag", () => {
  for (const [location, workplace] of [
    ["Chicago (Hybrid Remote)", "hybrid"],
    ["On-site - Remote lab", "onsite"],
  ]) {
    const [job] = jobsFromCareerPage(
      page([
        {
          ...QA_POSTING,
          jobLocation: { address: { addressLocality: location, addressCountry: "US" } },
        },
      ]),
      "https://acme.com/c",
    );
    assert.equal(job!.workplace, workplace);
    assert.equal(job!.remote, false);
  }
});

test("stated pay is carried; unstated pay is never invented", () => {
  const withPay = jobsFromCareerPage(
    page([
      {
        ...QA_POSTING,
        baseSalary: {
          "@type": "MonetaryAmount",
          currency: "USD",
          value: { "@type": "QuantitativeValue", minValue: 120000, maxValue: 150000, unitText: "YEAR" },
        },
      },
    ]),
    "https://acme.com/c",
  );
  assert.ok(withPay[0]!.salary, "stated pay should survive");
  assert.equal(jobsFromCareerPage(page([QA_POSTING]), "https://acme.com/c")[0]!.salary, null);
});

test("descriptions are reduced to a snippet without markup", () => {
  const [job] = jobsFromCareerPage(page([QA_POSTING]), "https://acme.com/c");
  assert.equal(job!.snippet.includes("<p>"), false);
  assert.ok(job!.snippet.startsWith("Own our test automation"));
});

test("HTML entities in a title or company are decoded, not shown raw", () => {
  // Seen live on a real careers page: "Data &amp; Agentic AI".
  const [job] = jobsFromCareerPage(
    page([{ ...QA_POSTING, title: "Data &amp; Agentic AI Consultant", hiringOrganization: { name: "Foo &amp; Bar" } }]),
    "https://acme.com/c",
  );
  assert.equal(job!.title, "Data & Agentic AI Consultant");
  assert.equal(job!.company, "Foo & Bar");
});

test("a page with no structured data yields nothing rather than guessing", () => {
  assert.deepEqual(jobsFromCareerPage("<html><body><h1>Careers</h1></body></html>", "https://acme.com/c"), []);
});

test("the same posting listed twice is returned once", () => {
  assert.equal(jobsFromCareerPage(page([QA_POSTING, QA_POSTING]), "https://acme.com/c").length, 1);
});

// ---------------------------------------------------------------------------
// Fetching one
// ---------------------------------------------------------------------------

test("expanding a career page filters by role and freshness", async () => {
  const html = page([
    QA_POSTING,
    { ...QA_POSTING, title: "Chef", url: "https://acme.com/careers/chef" },
    { ...QA_POSTING, title: "QA Analyst", datePosted: "2026-01-01T00:00:00Z", url: "https://acme.com/careers/old" },
  ]);
  const result = await expandCareerPage("https://acme.com/careers", {
    roles: ["QA Engineer"],
    freshness_hours: 24,
    widen_roles: false,
    now: Date.parse("2026-08-26T15:00:00Z"),
    fetch: async () => ({ ok: true, status: 200, text: html }),
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["QA Engineer"],
  );
  assert.equal(result.meta.postings_seen, 3);
});

test("a page that cannot be read is a warning, not a throw", async () => {
  const result = await expandCareerPage("https://acme.com/careers", {
    fetch: async () => ({ ok: false, status: 503, text: "" }),
  });
  assert.deepEqual(result.jobs, []);
  assert.ok(result.warnings.some((w) => w.includes("503")));
});

test("a page with no postings says so, rather than looking like a company that is not hiring", async () => {
  const result = await expandCareerPage("https://acme.com/careers", {
    fetch: async () => ({ ok: true, status: 200, text: "<html>nothing</html>" }),
  });
  assert.deepEqual(result.jobs, []);
  assert.ok(result.warnings.some((w) => /structured|JobPosting/i.test(w)));
});

test("property: a job from a career page never invents a date or a company", () => {
  fc.assert(
    fc.property(
      fc.string({ maxLength: 30 }),
      fc.option(fc.constant("2026-08-26T09:00:00Z"), { nil: undefined }),
      (title, date) => {
        const jobs = jobsFromCareerPage(
          page([{ "@type": "JobPosting", title, datePosted: date, url: "https://acme.com/x" }]),
          "https://acme.com/c",
        );
        for (const job of jobs) {
          assert.equal(job.posted_at, date ? new Date(date).toISOString() : null);
          assert.equal(job.salary, null);
        }
      },
    ),
  );
});

// ---------------------------------------------------------------------------
// Following a listing page to the postings it links
// ---------------------------------------------------------------------------

test("job links are recognised, and assets and navigation are not", () => {
  const html = `
    <a href="/jobs/1234/qa-engineer">QA Engineer</a>
    <a href="/careers/senior-sdet">Senior SDET</a>
    <a href="/assets/css/jobs.css">styles</a>
    <a href="/images/job-fair.png">picture</a>
    <a href="/job-alerts/">Job alerts</a>
    <a href="/jobs.pdf">Download</a>
    <a href="mailto:jobs@acme.com">Email us</a>
    <a href="https://elsewhere.example/jobs/9">Offsite</a>
  `;
  assert.deepEqual(jobLinksIn(html, "https://acme.com/careers"), [
    "https://acme.com/jobs/1234/qa-engineer",
    "https://acme.com/careers/senior-sdet",
  ]);
});

test("a listing page is followed to its postings when it states none itself", async () => {
  const listing = '<a href="/jobs/1/qa-engineer">QA Engineer</a><a href="/jobs/2/chef">Chef</a>';
  const detail = (title: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title,
      datePosted: "2026-08-26T09:00:00Z",
      hiringOrganization: { name: "Acme" },
      url: `https://acme.com/jobs/${title}`,
    })}</script>`;
  const fetched: string[] = [];
  const result = await expandCareerPage("https://acme.com/careers", {
    follow: true,
    roles: ["QA Engineer"],
    widen_roles: false,
    now: Date.parse("2026-08-26T15:00:00Z"),
    fetch: async (url) => {
      fetched.push(url);
      if (url.endsWith("/careers")) return { ok: true, status: 200, text: listing };
      return { ok: true, status: 200, text: detail(url.includes("chef") ? "Chef" : "QA Engineer") };
    },
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["QA Engineer"],
  );
  assert.equal(fetched.length, 3, "the listing, then both postings it linked");
  assert.equal(result.meta.pages_followed, 2);
});

test("following is capped, so a big careers page cannot become a crawl", async () => {
  const listing = Array.from({ length: 60 }, (_, i) => `<a href="/jobs/${i}/role-${i}">Role ${i}</a>`).join("");
  let fetches = 0;
  const result = await expandCareerPage("https://acme.com/careers", {
    follow: true,
    fetch: async (url) => {
      fetches++;
      return { ok: true, status: 200, text: url.endsWith("/careers") ? listing : "<html>no markup</html>" };
    },
  });
  assert.ok(result.meta.pages_followed <= MAX_FOLLOWED_PAGES, `followed ${result.meta.pages_followed}`);
  assert.ok(fetches <= MAX_FOLLOWED_PAGES + 1);
});

test("a page that states its own postings is never followed", async () => {
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "QA Engineer",
    datePosted: "2026-08-26T09:00:00Z",
    url: "https://acme.com/j/1",
  })}</script><a href="/jobs/2/other">Other</a>`;
  let fetches = 0;
  await expandCareerPage("https://acme.com/careers", {
    follow: true,
    now: Date.parse("2026-08-26T15:00:00Z"),
    fetch: async () => {
      fetches++;
      return { ok: true, status: 200, text: html };
    },
  });
  assert.equal(fetches, 1, "the listing already answered the question");
});

test("a followed page that cannot be read costs only itself", async () => {
  const listing = '<a href="/jobs/1/a">A</a><a href="/jobs/2/b">B</a>';
  const good = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "B",
    datePosted: "2026-08-26T09:00:00Z",
    url: "https://acme.com/jobs/2/b",
  })}</script>`;
  const result = await expandCareerPage("https://acme.com/careers", {
    follow: true,
    now: Date.parse("2026-08-26T15:00:00Z"),
    fetch: async (url) => {
      if (url.endsWith("/careers")) return { ok: true, status: 200, text: listing };
      if (url.includes("/1/")) throw new Error("connection reset");
      return { ok: true, status: 200, text: good };
    },
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["B"],
  );
});

test("career pages preserve structured remote assertions over attendance wording", () => {
  for (const title of ["QA Engineer (in-person onboarding)", "QA Engineer (On-site)", "QA Engineer (Hybrid Remote)"]) {
    const [job] = jobsFromCareerPage(
      page([{ ...QA_POSTING, title, jobLocationType: "TELECOMMUTE" }]),
      "https://acme.com/c",
    );
    assert.equal(job!.workplace, "remote", title);
    assert.equal(job!.remote, true, title);
  }
});
