import test from "node:test";
import assert from "node:assert/strict";

import { roleSlug, locationSlug, browseUrls, postingsInPage, slugMatchesRole } from "../src/core/wellfound.js";

// Wellfound has no per-company board API, and /company/<name> answers 403 to anything that is not a browser — so the "stale hit points at a board" trick that makes Greenhouse, Lever and Ashby work has nothing to grip.

test("seniority is stripped from a role slug", () => {
  // "senior-qa-engineer" is not a browse page; "qa-engineer" is.
  assert.equal(roleSlug("Senior QA Engineer"), "qa-engineer");
  assert.equal(roleSlug("Staff QA Automation Engineer"), "qa-automation-engineer");
  assert.equal(roleSlug("QA Engineer II"), "qa-engineer");
});

test("locations become kebab-case", () => {
  assert.equal(locationSlug("United States"), "united-states");
  assert.equal(locationSlug("New York, NY"), "new-york-ny");
});

test("both the remote and located lists are read", () => {
  const urls = browseUrls(["QA Engineer"], "United States");
  assert.deepEqual(urls, [
    "https://wellfound.com/role/r/qa-engineer",
    "https://wellfound.com/role/l/qa-engineer/united-states",
  ]);
});

test("without a location only the remote list is read", () => {
  assert.deepEqual(browseUrls(["QA Engineer"]), ["https://wellfound.com/role/r/qa-engineer"]);
});

test("the page fetch count is capped however many roles are asked for", () => {
  const many = Array.from({ length: 40 }, (_, i) => `Role ${i} Engineer`);
  assert.ok(browseUrls(many, "United States").length <= 12);
});

test("postings are pulled out of a browse page and deduplicated", () => {
  const html = `
    <a href="/jobs/4627136-senior-qa-engineer">x</a>
    <a href="/jobs/4627136-senior-qa-engineer">dup</a>
    <a href="/jobs/4612870-senior-qa-engineer">y</a>
    <a href="/company/hometeams">co</a>`;
  const found = postingsInPage(html);
  assert.equal(found.length, 2);
  assert.equal(found[0].url, "https://wellfound.com/jobs/4627136-senior-qa-engineer");
  assert.equal(found[0].slug, "senior-qa-engineer");
});

test("an unrecognised role slug cannot smuggle in a generic list", () => {
  // /role/r/nonsense-role-xyz does not 404 — it serves 200 with 51 unrelated jobs.
  assert.equal(slugMatchesRole("senior-qa-engineer", ["QA Engineer"]), true);
  // A narrower title still counts: someone searching "QA Engineer" wants the automation variant too.
  assert.equal(slugMatchesRole("qa-automation-engineer", ["QA Engineer"]), true);
  // These are what the generic fallback list is full of, and they must not pass.
  assert.equal(slugMatchesRole("android-developer", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("staff-offensive-security-engineer", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("senior-software-engineer-full-stack", ["QA Engineer"]), false);
  assert.equal(slugMatchesRole("web-engineer", ["QA Engineer"]), false);
});

test("the HomeTeams posting matches a senior QA search", () => {
  assert.equal(slugMatchesRole("senior-qa-engineer", ["Senior QA Engineer"]), true);
});

test("no roles means no filtering", () => {
  assert.equal(slugMatchesRole("anything-at-all", []), true);
});

// P2 from review: httpFetch throws RateLimitedError for a 429 rather than returning the response, and the catch recorded every throw as status 0 — so a real rate limit was reported as an unreachable host.
test("a 429 from the transport is recorded as 429, not as an unreachable page", async () => {
  const { discoverWellfound } = await import("../src/core/wellfound.js");
  const { RateLimitedError } = await import("../src/core/http.js");
  const result = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 3,
    fetchPage: async (url) => {
      throw new RateLimitedError(url);
    },
  });
  assert.equal(result.pages.length, 1, "discovery stops on the first refusal");
  assert.equal(result.pages[0]!.status, 429);
  assert.equal(result.stopped, "rate_limit");
});

test("an ordinary transport failure is still status 0 and does not stop the crawl", async () => {
  const { discoverWellfound } = await import("../src/core/wellfound.js");
  const result = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 2,
    fetchPage: async () => {
      throw new Error("socket hang up");
    },
  });
  assert.equal(
    result.pages.every((p) => p.status === 0),
    true,
  );
  assert.equal(result.pages.length, 2, "an outage is not a refusal; the next page is still tried");
});

// The leg has to tell those two apart, since one is retryable soon and the other means the platform went unsearched.
test("the leg reads a real 429 as rate limiting rather than an outage", async () => {
  const { wellfoundLeg } = await import("../src/core/wellfoundLeg.js");
  const { RateLimitedError } = await import("../src/core/http.js");
  const { discoverWellfound } = await import("../src/core/wellfound.js");
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: (input) =>
        discoverWellfound({
          ...input,
          fetchPage: async (url) => {
            throw new RateLimitedError(url);
          },
        }),
      verify: async () => {
        throw new Error("must not verify");
      },
    },
  );
  assert.equal(result.meta.rate_limited, true);
  assert.equal(result.meta.failed, false, "rate limited is not unreachable");
  assert.equal(result.meta.unreachable, 0);
  assert.match(result.warnings.join(" "), /rate-limited/);
});

// P2 from review: browseUrls truncates to MAX_PAGES and a budget can stop the crawl, and neither showed up anywhere — so bounded coverage was reported as complete whenever the pages that did run avoided a 429.
test("truncating the planned pages is reported, not silent", async () => {
  const { discoverWellfound, plannedBrowseUrls } = await import("../src/core/wellfound.js");
  const roles = Array.from({ length: 20 }, (_, i) => `Role${i} Engineer`);
  const planned = plannedBrowseUrls(roles, "United States").length;
  assert.ok(planned > 12, "these roles ask for more pages than the cap allows");

  const result = await discoverWellfound({
    roles,
    location: "United States",
    max_pages: 2,
    fetchPage: async () => new Response("", { status: 200 }),
  });
  assert.equal(result.planned, planned);
  assert.equal(result.pages.length, 2);
  assert.equal(result.stopped, "page_cap");
});

test("the leg warns that the unread roles went unsearched", async () => {
  const { wellfoundLeg } = await import("../src/core/wellfoundLeg.js");
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: [],
        pages: [{ url: "a", status: 200, postings: 0, kept: 0 }],
        planned: 9,
        stopped: "page_cap",
      }),
      verify: async () => {
        throw new Error("must not verify");
      },
    },
  );
  assert.equal(result.meta.planned, 9);
  assert.equal(result.meta.read, 1);
  assert.match(result.warnings.join(" "), /Read 1 of 9 Wellfound browse page/);
  assert.match(result.warnings.join(" "), /were not searched on Wellfound/);
});

test("the sweep caps a leg that read fewer pages than the roles asked for", async () => {
  const { createSweepRunner } = await import("../src/core/sweepRunner.js");
  let state: string | undefined;
  let detail: string | undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [{ url: "a", status: 200, postings: 0, kept: 0 }],
          unreachable: 0,
          planned: 9,
          read: 1,
          stopped: "page_cap" as const,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 1,
          urls_found: 0,
          urls_verified: 0,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 0,
          elapsed_ms: 1,
        },
      }),
    },
  );
  await runner({
    onJob: () => {},
    onProgress: () => {},
    onWarning: () => {},
    onLeg: (leg, _l, update) => {
      if (leg === "wellfound-roles" && update.state) {
        state = update.state;
        detail = update.detail;
      }
    },
  });
  assert.equal(state, "capped", "reading 1 of 9 planned pages is not complete coverage");
  assert.match(detail ?? "", /read 1 of 9 browse pages/);
});

// P2 from review: the budget was checked before the 1.2s inter-page gap but not after it, so a call just inside its budget slept and then started a request with a 20-second timeout past the deadline it exists to respect.
test("no browse page is started after the budget expires during the gap", async () => {
  const { discoverWellfound } = await import("../src/core/wellfound.js");
  const startedAt: number[] = [];
  const begun = Date.now();
  const result = await discoverWellfound({
    roles: ["QA Engineer", "SDET", "Test Engineer"],
    max_pages: 6,
    // Shorter than the 1.2s gap, so the budget expires while page 2 is waiting out the pause — the case a pre-gap check alone cannot catch.
    budget_ms: 1_000,
    fetchPage: async () => {
      startedAt.push(Date.now() - begun);
      return new Response("", { status: 200 });
    },
  });
  assert.equal(startedAt.length, 1, "the second page would have started past the deadline");
  assert.ok(startedAt[0]! < 1_000, "the first page started inside the budget");
  assert.equal(result.stopped, "budget");
  assert.ok(Date.now() - begun < 3_000, "and it did not sit through another gap to find out");
});
