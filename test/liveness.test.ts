import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { checkLiveness, filterLive } from "../src/core/liveness.js";
import { looksClosed } from "../src/enrich/page.js";
import { RateLimitedError, TransientError, BlockedError } from "../src/core/http.js";
import type { Job } from "../src/core/types.js";
import { urlOf } from "./helpers/urlOf.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stubs global fetch with a canned response per requested URL. */
function stubFetch(responses: Record<string, { status?: number; body?: string; url?: string }>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const requested = typeof input === "string" ? input : urlOf(input);
    const canned = responses[requested] ?? { status: 404 };
    const status = canned.status ?? 200;
    return {
      status,
      ok: status >= 200 && status < 300,
      url: canned.url ?? requested,
      text: async () => canned.body ?? "",
      json: async (): Promise<unknown> => JSON.parse(canned.body ?? "{}"),
    } as Response;
  }) as typeof fetch;
}

test("a 200 posting page is live", async () => {
  stubFetch({ "https://jobs.lever.co/acme/1": { body: "<h1>Product Manager</h1> Apply now" } });
  const verdict = await checkLiveness("https://jobs.lever.co/acme/1");
  assert.equal(verdict.live, true);
});

test("a 404 is dead", async () => {
  stubFetch({ "https://jobs.lever.co/acme/1": { status: 404 } });
  const verdict = await checkLiveness("https://jobs.lever.co/acme/1");
  assert.equal(verdict.live, false);
  assert.match(verdict.reason ?? "", /404/);
});

test("a 410 is dead", async () => {
  stubFetch({ "https://jobs.lever.co/acme/1": { status: 410 } });
  assert.equal((await checkLiveness("https://jobs.lever.co/acme/1")).live, false);
});

test("a closed-posting notice on a 200 page is dead", async () => {
  stubFetch({
    "https://jobs.lever.co/acme/1": {
      body: "<main><p>This job is no longer available.</p></main>",
    },
  });
  const verdict = await checkLiveness("https://jobs.lever.co/acme/1");
  assert.equal(verdict.live, false);
  assert.match(verdict.reason ?? "", /closed/);
});

test("a redirect to the board root means the posting is gone", async () => {
  stubFetch({
    "https://jobs.lever.co/acme/1": { body: "<h1>Careers at Acme</h1>", url: "https://jobs.lever.co/acme" },
  });
  const verdict = await checkLiveness("https://jobs.lever.co/acme/1");
  assert.equal(verdict.live, false);
  assert.match(verdict.reason ?? "", /redirected/);
});

test("being blocked from checking is not evidence the posting is gone", async () => {
  stubFetch({ "https://jobs.lever.co/acme/1": { status: 403 } });
  const verdict = await checkLiveness("https://jobs.lever.co/acme/1");
  assert.equal(verdict.live, true);
  assert.match(verdict.reason ?? "", /unverified/);
});

test("an unreachable host is dropped rather than returned unchecked", async () => {
  globalThis.fetch = (async () => {
    throw new Error("ENOTFOUND");
  }) as typeof fetch;
  const verdict = await checkLiveness("https://gone.example/jobs/1");
  assert.equal(verdict.live, false);
});

test("filterLive splits a batch into live and dead", async () => {
  stubFetch({
    "https://jobs.lever.co/acme/1": { body: "Apply now" },
    "https://jobs.lever.co/acme/2": { status: 404 },
  });
  const jobs: Job[] = [1, 2].map((n) => ({
    id: String(n),
    title: "Product Manager",
    company: "Acme",
    location: "Remote",
    remote: true,
    posted_at: null,
    freshness_confidence: "low",
    source: "lever",
    apply_url: `https://jobs.lever.co/acme/${n}`,
    snippet: "",
    salary: null,
  }));

  const result = await filterLive(jobs, 2);
  assert.deepEqual(
    result.live.map((j) => j.id),
    ["1"],
  );
  assert.deepEqual(
    result.dead.map((d) => d.job.id),
    ["2"],
  );
});

test("looksClosed matches the common ATS closure notices", () => {
  assert.equal(looksClosed("We are no longer accepting applications for this role"), true);
  assert.equal(looksClosed("This position has been filled"), true);
  assert.equal(looksClosed("Apply now to join our team"), false);
});

// P1 from review: httpFetch throws RateLimitedError for a real 429, and treating that as unreachable dropped live postings as dead.
test("a thrown rate limit is indeterminate, not a dead posting", async () => {
  globalThis.fetch = (async () => {
    throw new RateLimitedError("https://example.com/jobs/1");
  }) as typeof fetch;
  const verdict = await checkLiveness("https://example.com/jobs/1");
  assert.equal(verdict.live, true, "a refusal is not evidence the posting is gone");
  assert.equal(verdict.blocked, true, "but it is not a confirmation either");
});

test("filterLive counts what the host refused", async () => {
  globalThis.fetch = (async () => {
    throw new RateLimitedError("https://example.com/jobs/1");
  }) as typeof fetch;
  const result = await filterLive([{ apply_url: "https://example.com/jobs/1" } as never]);
  assert.equal(result.blocked, 1);
  assert.equal(result.live.length, 1, "kept, because it was never checked");
  assert.equal(result.dead.length, 0);
});

// P1 from review: httpFetch raises TransientError after repeated 5xx, and calling that "unreachable" removed a live posting for a host's temporary outage.
test("a server outage is unverified, not a dead posting", async () => {
  globalThis.fetch = (async () => {
    throw new TransientError("https://example.com/jobs/1", 503);
  }) as typeof fetch;
  const verdict = await checkLiveness("https://example.com/jobs/1");
  assert.equal(verdict.live, true, "a 503 is not evidence the posting closed");
  assert.equal(verdict.blocked, true, "but it is not a confirmation either");
});

test("a refusal that throws is unverified too", async () => {
  globalThis.fetch = (async () => {
    throw new BlockedError("https://example.com/jobs/1", 403);
  }) as typeof fetch;
  const verdict = await checkLiveness("https://example.com/jobs/1");
  assert.equal(verdict.live, true);
  assert.equal(verdict.blocked, true);
});

// P2 from review: a 429 collapsed into an untyped block, so Wellfound reported unverified postings with rate_limited false.
test("a 429 liveness refusal is typed as rate limiting", async () => {
  stubFetch({ "https://wellfound.com/jobs/1": { status: 429 } });
  const verdict = await checkLiveness("https://wellfound.com/jobs/1");
  assert.equal(verdict.blocked, true);
  assert.equal(verdict.rateLimited, true);
});

test("a 403 liveness refusal is blocked but not rate limiting", async () => {
  stubFetch({ "https://wellfound.com/jobs/1": { status: 403 } });
  const verdict = await checkLiveness("https://wellfound.com/jobs/1");
  assert.equal(verdict.blocked, true);
  assert.equal(verdict.rateLimited, false);
});

test("filterLive carries the rate-limited count out of the batch", async () => {
  stubFetch({
    "https://wellfound.com/jobs/1": { status: 429 },
    "https://wellfound.com/jobs/2": { status: 403 },
  });
  const jobs = ["https://wellfound.com/jobs/1", "https://wellfound.com/jobs/2"].map(
    (url) => ({ apply_url: url }) as Job,
  );
  const outcome = await filterLive(jobs, 2);
  assert.equal(outcome.blocked, 2);
  assert.equal(outcome.rateLimited, 1);
});

// Staff review finding 11: a 200 landing page reached from /careers?gh_jid=123 at /careers was counted as the live posting, because the path had not changed.
for (const param of ["gh_jid", "jobId"]) {
  test(`a redirect that drops ${param} to a page without the posting is not live`, async () => {
    const from = `https://acme.com/careers?${param}=123456`;
    stubFetch({ [from]: { body: "<h1>Join Acme</h1> See all our openings", url: "https://acme.com/careers" } });
    const verdict = await checkLiveness(from, "Senior SDET");
    assert.equal(verdict.live, false);
    assert.match(verdict.reason ?? "", /123456/);
  });
}

test("a page that still shows the posting after losing its parameter is live", async () => {
  const from = "https://acme.com/careers?gh_jid=123456";
  stubFetch({ [from]: { body: "<h1>Senior SDET</h1> Apply now", url: "https://acme.com/careers" } });
  assert.equal((await checkLiveness(from, "Senior SDET")).live, true);
});

test("a canonical redirect that moves the id into the path is live", async () => {
  const from = "https://acme.com/careers?gh_jid=123456";
  stubFetch({ [from]: { body: "<h1>Join us</h1> Apply now", url: "https://acme.com/careers/jobs/123456" } });
  assert.equal((await checkLiveness(from, "Senior SDET")).live, true);
});

test("dropping only tracking parameters is not treated as losing the posting", async () => {
  const from = "https://jobs.lever.co/acme/4f1c2b7e-8a9d-4c3b-9e2f-1a2b3c4d5e6f?utm_source=x&lever-source=y";
  stubFetch({
    [from]: {
      body: "<h1>Join us</h1> Apply now",
      url: "https://jobs.lever.co/acme/4f1c2b7e-8a9d-4c3b-9e2f-1a2b3c4d5e6f",
    },
  });
  assert.equal((await checkLiveness(from)).live, true);
});
