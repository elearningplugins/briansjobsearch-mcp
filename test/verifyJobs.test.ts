import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { verifyJobs, MAX_VERIFY_URLS, closedReason } from "../src/core/verifyJobs.js";
import { EMBRACE_DATE_OPENED, stubEmbraceZoho } from "./helpers/zohoEmbraceStub.js";
import { urlOf } from "./helpers/urlOf.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const GH = "https://boards-api.greenhouse.io/v1/boards";

/** Serves Greenhouse board API payloads and posting pages from a fixture map. */
function stubAts(jobs: Record<string, { title: string; posted: string | null; status?: number }>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const match = Object.keys(jobs).find((id) => url.includes(id));
    const job = match ? jobs[match] : undefined;

    if (!job) return { status: 404, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
    if (job.status && job.status !== 200) {
      return { status: job.status, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
    }

    if (url.startsWith(GH)) {
      return {
        status: 200,
        ok: true,
        url,
        json: async () => ({
          title: job.title,
          company_name: "Acme",
          absolute_url: `https://acme.com/careers/${match}`,
          location: { name: "Remote" },
          first_published: job.posted,
          content: "A job.",
        }),
        text: async () => "",
      } as Response;
    }
    // The liveness fetch of the posting page.
    return {
      status: 200,
      ok: true,
      url,
      text: async () => `<h1>${job.title}</h1> Apply now`,
      json: async () => ({}),
    } as Response;
  }) as typeof fetch;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

test("a live posting comes back with an authoritative timestamp", async () => {
  stubAts({ "111": { title: "Product Manager", posted: hoursAgo(2) } });
  const result = await verifyJobs({ urls: ["https://job-boards.greenhouse.io/acme/jobs/111"] });

  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].title, "Product Manager");
  assert.equal(result.jobs[0].freshness_confidence, "high");
  // Greenhouse's absolute_url wins: apply on the company's own page.
  assert.equal(result.jobs[0].apply_url, "https://acme.com/careers/111");
});

test("a posting outside the window is rejected with the reason given", async () => {
  stubAts({ "222": { title: "Product Manager", posted: hoursAgo(100) } });
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/222"],
    freshness_hours: 24,
  });

  assert.equal(result.jobs.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /before the 24h window/);
});

test("verify_jobs preserves explicit Ashby and Lever workplace classifications", async (t) => {
  for (const source of ["ashby", "lever"] as const) {
    await t.test(source, async () => {
      const id = "b33161f0-1879-40c6-918a-4894fd8f0119";
      const url =
        source === "ashby" ? `https://jobs.ashbyhq.com/conflicting/${id}` : `https://jobs.lever.co/conflicting/${id}`;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify(
            source === "ashby"
              ? {
                  jobs: [
                    {
                      id,
                      title: "QA Engineer",
                      location: "Chicago",
                      publishedAt: hoursAgo(1),
                      isRemote: true,
                      workplaceType: "Hybrid",
                      jobUrl: url,
                    },
                  ],
                }
              : {
                  text: "QA Engineer",
                  categories: { location: "Remote - Chicago" },
                  workplaceType: "Hybrid Remote",
                  createdAt: Date.now(),
                  hostedUrl: url,
                },
          ),
          { status: 200 },
        )) as typeof fetch;
      const result = await verifyJobs({ urls: [url], require_live: false });
      assert.equal(result.jobs.length, 1);
      assert.equal(result.jobs[0]!.workplace, "hybrid");
      assert.equal(result.jobs[0]!.remote, false);
    });
  }
});

test("freshness_hours: 0 skips the window entirely", async () => {
  stubAts({ "333": { title: "Product Manager", posted: hoursAgo(1000) } });
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/333"],
    freshness_hours: 0,
  });
  assert.equal(result.jobs.length, 1);
});

test("a dead posting is rejected rather than returned", async () => {
  stubAts({ "444": { title: "Gone", posted: hoursAgo(1), status: 404 } });
  const result = await verifyJobs({ urls: ["https://job-boards.greenhouse.io/acme/jobs/444"] });

  assert.equal(result.jobs.length, 0);
  assert.equal(result.rejected.length, 1);
});

test("duplicate and non-http entries are dropped before any fetching", async () => {
  stubAts({ "555": { title: "Product Manager", posted: hoursAgo(1) } });
  const result = await verifyJobs({
    urls: [
      "https://job-boards.greenhouse.io/acme/jobs/555",
      "https://job-boards.greenhouse.io/acme/jobs/555",
      "not-a-url",
      "ftp://example.com/job",
    ],
  });
  assert.equal(result.meta.submitted, 1);
  assert.match(result.warnings.join(" "), /duplicates or not http/);
});

test("an undated posting is kept but flagged, and warned about", async () => {
  stubAts({ "666": { title: "Product Manager", posted: null } });
  const result = await verifyJobs({ urls: ["https://job-boards.greenhouse.io/acme/jobs/666"] });

  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].posted_at, null);
  assert.equal(result.jobs[0].freshness_confidence, "low");
  assert.match(result.warnings.join(" "), /no trustworthy timestamp/);
});

test("drop_undated removes it instead, with a reason", async () => {
  stubAts({ "777": { title: "Product Manager", posted: null } });
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/777"],
    drop_undated: true,
  });
  assert.equal(result.jobs.length, 0);
  assert.match(result.rejected[0].reason, /no trustworthy posted date/);
});

test("disabling the liveness check says so plainly", async () => {
  stubAts({ "888": { title: "Product Manager", posted: hoursAgo(1) } });
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/888"],
    require_live: false,
  });
  assert.match(result.warnings.join(" "), /not been confirmed/);
});

test("exclude terms filter and report", async () => {
  stubAts({ "999": { title: "Product Manager", posted: hoursAgo(1) } });
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/999"],
    exclude: ["Acme"],
  });
  assert.equal(result.jobs.length, 0);
  assert.match(result.rejected[0].reason, /exclude term/);
});

test("an empty input is an empty result with a warning, never an error", async () => {
  const result = await verifyJobs({ urls: ["nonsense"] });
  assert.equal(result.jobs.length, 0);
  assert.match(result.warnings.join(" "), /No usable URLs/);
});

test("the batch is capped and the cap is disclosed", async () => {
  stubAts({ job: { title: "Product Manager", posted: hoursAgo(1) } });
  const urls = Array.from({ length: MAX_VERIFY_URLS + 5 }, (_, i) => `https://acme.com/job/${i}`);
  const result = await verifyJobs({ urls, freshness_hours: 0, require_live: false });
  assert.equal(result.meta.submitted, MAX_VERIFY_URLS);
  assert.match(result.warnings.join(" "), new RegExp(`first ${MAX_VERIFY_URLS}`));
});

test("a closed posting says which evidence closed it", () => {
  assert.equal(closedReason("gone", "HTTP 404"), "the posting is gone (HTTP 404)");
  assert.equal(
    closedReason("delisted", "Ashby marks it isListed: false"),
    "the platform no longer lists this posting (Ashby marks it isListed: false)",
  );
  assert.equal(
    closedReason("stated-filled", 'the page says "this position has been filled"'),
    'the posting says it is closed (the page says "this position has been filled")',
  );
  // Named as the employer's claim, not as fact: an unmaintained expiry date is
  // a common false positive and the caller should be able to see it as one.
  assert.equal(closedReason("expired", "2026-05-20"), "the employer's stated expiry has passed (2026-05-20)");
  assert.equal(closedReason("gone"), "the posting is gone");
});

test("an elapsed validThrough is reported with its date, not as a bare closure", async () => {
  const page = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "Quality Assurance Analyst",
    datePosted: "2026-05-17",
    validThrough: "2026-05-20",
    hiringOrganization: { name: "City of Detroit" },
  })}</script>`;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => page,
    }) as Response) as typeof fetch;

  const result = await verifyJobs({
    urls: ["https://www.governmentjobs.com/careers/detroit/jobs/5337305/qa-analyst"],
    freshness_hours: 0,
  });
  assert.equal(result.jobs.length, 0, "an expired posting should not be returned");
  const reason = result.rejected?.[0]?.reason ?? "";
  assert.match(reason, /expiry has passed/);
  // The date is the point: without it there is no way to judge whether the
  // employer simply never updated the field.
  assert.match(reason, /2026-05-20/);
});

test("verify_jobs reads Zoho Date_Opened without expand_boards", async () => {
  stubEmbraceZoho();
  const result = await verifyJobs({
    urls: ["https://embracesoftwareinc.zohorecruit.com/jobs/careers/720166000044120234/Senior-QA-Automation-Engineer"],
    // Day-resolution midnight UTC falls outside a strict 24h window the next morning.
    freshness_hours: 24 * 14,
    require_live: true,
  });
  assert.equal(result.jobs.length, 1, `rejected=${JSON.stringify(result.rejected)}`);
  const job = result.jobs[0];
  assert.match(job.title, /senior qa automation/i);
  assert.ok(job.posted_at, "Date_Opened should populate posted_at");
  assert.equal(job.posted_at, `${EMBRACE_DATE_OPENED}T00:00:00.000Z`);
  assert.equal(job.freshness_confidence, "medium");
  assert.equal(job.source, "zoho");
});

/** Like stubAts, but the liveness fetch of the named posting is refused with a 429. */
function stubAtsRefusingLiveness(jobs: Record<string, { title: string; posted: string | null }>, refuse: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const match = Object.keys(jobs).find((id) => url.includes(id));
    const job = match ? jobs[match] : undefined;
    if (!job) return { status: 404, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
    if (url.startsWith(GH)) {
      return {
        status: 200,
        ok: true,
        url,
        json: async () => ({
          title: job.title,
          company_name: "Acme",
          absolute_url: `https://acme.com/careers/${match}`,
          location: { name: "Remote" },
          first_published: job.posted,
          content: "A job.",
        }),
        text: async () => "",
      } as Response;
    }
    if (match === refuse) {
      return { status: 429, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
    }
    return {
      status: 200,
      ok: true,
      url,
      text: async () => `<h1>${job.title}</h1> Apply now`,
      json: async () => ({}),
    } as Response;
  }) as typeof fetch;
}

// P2 from review: the count was taken before the limit, so it could report more unverified postings than were returned, or one the limit had cut away entirely.
test("unverified_live counts only the postings actually returned", async () => {
  const fixture = {
    "111": { title: "Product Manager", posted: hoursAgo(2) },
    "222": { title: "Staff Engineer", posted: hoursAgo(3) },
  };
  const urls = ["https://job-boards.greenhouse.io/acme/jobs/111", "https://job-boards.greenhouse.io/acme/jobs/222"];

  stubAtsRefusingLiveness(fixture, "222");
  const capped = await verifyJobs({ urls, limit: 1 });
  assert.equal(capped.jobs.length, 1, "the limit kept one");
  assert.equal(capped.meta.unverified_live, 0, "and the refused posting was not it");
  assert.ok(!capped.warnings.some((w) => w.includes("not liveness-checked")), "so there is nothing to disclose");

  stubAtsRefusingLiveness(fixture, "222");
  const both = await verifyJobs({ urls, limit: 25 });
  assert.equal(both.jobs.length, 2, "both are returned, the refused one included");
  assert.equal(both.meta.unverified_live, 1, "and now it counts");
  assert.ok(
    both.warnings.some((w) => w.includes("not liveness-checked")),
    "and is disclosed",
  );
});

// P1 from review: enrichPage returned null for a 403, so a refused posting became "no job posting could be read" with blocked: 0 and the leg looked complete.
test("a 403 during enrichment is a refusal, not an unreadable page", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    return { status: 403, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
  }) as typeof fetch;

  const result = await verifyJobs({ urls: ["https://wellfound.com/jobs/1-qa"] });
  assert.equal(result.meta.blocked, 1, "the host refused; it did not serve an empty page");
  assert.ok(
    result.rejected.some((r) => r.reason.includes("refused or failed")),
    `expected a refusal reason, got ${JSON.stringify(result.rejected)}`,
  );
  assert.ok(
    result.warnings.some((w) => w.includes("refused or failed the request")),
    "and it is disclosed",
  );
  assert.equal(result.meta.blocked_rate_limited, 0, "a 403 is a refusal, not rate limiting");
});

// P1 from review: meta.unverified_urls was returned but undeclared, so structuredContent violated a schema that sets additionalProperties: false.
test("the verify_jobs output schema declares every field the tool returns", async () => {
  const { verifyJobsOutputSchema } = await import("../src/mcp/outputSchemas.js");
  const { z } = await import("zod");
  const fixture = {
    "111": { title: "Product Manager", posted: hoursAgo(2) },
    "222": { title: "Staff Engineer", posted: hoursAgo(3) },
  };
  stubAtsRefusingLiveness(fixture, "222");
  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/111", "https://job-boards.greenhouse.io/acme/jobs/222"],
  });
  assert.ok(result.meta.unverified_urls.length > 0, "the run really did produce the field");
  // Strict on meta too, because that is the object the undeclared fields were landing in.
  const metaShape = (verifyJobsOutputSchema.meta as unknown as { shape: Record<string, unknown> }).shape;
  const parsed = z
    .object({ ...verifyJobsOutputSchema, meta: z.object(metaShape as never).strict() })
    .strict()
    .safeParse(result);
  assert.ok(parsed.success, `structuredContent must satisfy its own schema: ${JSON.stringify(parsed.error?.issues)}`);
});

// P2 from review: requests was incremented once per candidate, so a Greenhouse posting whose structured API misses and whose page is read as a fallback reported two of the three fetches it made.
test("meta.requests counts the requests actually issued, fallbacks included", async () => {
  let fetched = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    fetched++;
    // The structured API misses, so enrichment falls back to reading the posting page, and liveness reads it again.
    if (url.startsWith(GH)) {
      return { status: 404, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
    }
    return {
      status: 200,
      ok: true,
      url,
      text: async () => `<h1>Product Manager</h1><p>Acme is hiring. Apply now.</p>`,
      json: async () => ({}),
    } as Response;
  }) as typeof fetch;

  const result = await verifyJobs({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/777"],
    freshness_hours: 0,
  });
  assert.ok(fetched > 1, `one candidate should cost more than one fetch here, got ${fetched}`);
  assert.equal(result.meta.requests, fetched);
});

test("verification preserves TELECOMMUTE over onsite title wording", async () => {
  globalThis.fetch = (async () =>
    new Response(
      `<script type="application/ld+json">${JSON.stringify({
        "@type": "JobPosting",
        title: "QA Engineer (in-person onboarding)",
        datePosted: hoursAgo(1),
        jobLocationType: "TELECOMMUTE",
        jobLocation: { address: { addressLocality: "Chicago", addressCountry: "US" } },
        hiringOrganization: { name: "Example" },
      })}</script>`,
      { status: 200 },
    )) as typeof fetch;
  const result = await verifyJobs({ urls: ["https://example.com/jobs/structured-remote"], require_live: false });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]!.workplace, "remote");
  assert.equal(result.jobs[0]!.remote, true);
});

test("each returned posting says whether its link was confirmed, refused or not checked", async () => {
  const fixture = {
    "111": { title: "Product Manager", posted: hoursAgo(2) },
    "222": { title: "Staff Engineer", posted: hoursAgo(3) },
  };
  stubAtsRefusingLiveness(fixture, "222");
  const urls = ["https://job-boards.greenhouse.io/acme/jobs/111", "https://job-boards.greenhouse.io/acme/jobs/222"];
  const checked = await verifyJobs({ urls });
  const status = Object.fromEntries(checked.jobs.map((job) => [job.title, job.link_status]));
  assert.deepEqual(status, { "Product Manager": "confirmed", "Staff Engineer": "unconfirmed" });

  stubAts(fixture);
  const unchecked = await verifyJobs({ urls, require_live: false });
  assert.deepEqual(
    unchecked.jobs.map((job) => job.link_status),
    ["unchecked", "unchecked"],
  );
});

// Staff review finding 1: requisitions sharing a company, title and location were grouped before the date and link checks, so whichever came first decided the outcome.

/** Greenhouse postings that share one title, each with its own age and its own answer to the liveness fetch. */
function stubTwins(postings: Record<string, { posted: string; live: number }>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const id = Object.keys(postings).find((key) => url.includes(key));
    const posting = id ? postings[id] : undefined;
    if (!posting) return new Response("", { status: 404 });
    if (url.startsWith(GH)) {
      return Response.json({
        title: "Senior SDET",
        company_name: "Acme",
        absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
        location: { name: "Austin, TX" },
        first_published: posting.posted,
        content: "A job.",
      });
    }
    if (posting.live !== 200) return new Response("", { status: posting.live });
    return new Response("<h1>Senior SDET</h1> Apply now", { status: 200 });
  }) as typeof fetch;
}

const twinUrl = (id: string) => `https://job-boards.greenhouse.io/acme/jobs/${id}`;

/** Every returned link with its status, primary and alternates alike, sorted so order cannot matter. */
function eligible(jobs: Array<{ apply_url: string; alternate_urls?: string[]; link_status?: string }>) {
  return jobs
    .flatMap((job) => [job.apply_url, ...(job.alternate_urls ?? [])].map((url) => `${url} ${job.link_status}`))
    .sort();
}

for (const [label, postings] of [
  ["a stale twin", { "501": { posted: hoursAgo(90), live: 200 }, "502": { posted: hoursAgo(2), live: 200 } }],
  ["a dead twin", { "501": { posted: hoursAgo(3), live: 404 }, "502": { posted: hoursAgo(2), live: 200 } }],
] as const) {
  test(`${label} never hides the live requisition, whichever comes first`, async () => {
    stubTwins(postings);
    const forward = await verifyJobs({ urls: [twinUrl("501"), twinUrl("502")], freshness_hours: 24 });
    const reverse = await verifyJobs({ urls: [twinUrl("502"), twinUrl("501")], freshness_hours: 24 });
    assert.deepEqual(eligible(forward.jobs), [`${twinUrl("502")} confirmed`]);
    assert.deepEqual(eligible(reverse.jobs), eligible(forward.jobs), "order changes nothing");
  });
}

test("a refused check on one twin leaves each link with its own status, in either order", async () => {
  stubTwins({ "501": { posted: hoursAgo(3), live: 429 }, "502": { posted: hoursAgo(2), live: 200 } });
  const forward = await verifyJobs({ urls: [twinUrl("501"), twinUrl("502")], freshness_hours: 24 });
  const reverse = await verifyJobs({ urls: [twinUrl("502"), twinUrl("501")], freshness_hours: 24 });
  assert.deepEqual(eligible(forward.jobs), [`${twinUrl("501")} unconfirmed`, `${twinUrl("502")} confirmed`]);
  assert.deepEqual(eligible(reverse.jobs), eligible(forward.jobs));
});

test("two live, confirmed twins are grouped into one row that keeps both links", async () => {
  stubTwins({ "501": { posted: hoursAgo(3), live: 200 }, "502": { posted: hoursAgo(2), live: 200 } });
  const result = await verifyJobs({ urls: [twinUrl("501"), twinUrl("502")], freshness_hours: 24 });
  assert.equal(result.jobs.length, 1);
  assert.deepEqual(eligible(result.jobs), [`${twinUrl("501")} confirmed`, `${twinUrl("502")} confirmed`]);
});
