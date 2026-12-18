import test from "node:test";
import assert from "node:assert/strict";

import {
  wellfoundLeg,
  WELLFOUND_VERIFY_CONCURRENCY,
  WELLFOUND_LEG_URL_CAP,
  type WellfoundLegResult,
} from "../src/core/wellfoundLeg.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { selectRoutes } from "../src/core/routeRegistry.js";
import type { Job } from "../src/core/types.js";
import { urlOf } from "./helpers/urlOf.js";

function job(url: string): Job {
  return {
    id: url,
    title: "QA Engineer",
    company: "Example",
    location: "Remote",
    remote: true,
    workplace: "remote",
    posted_at: new Date().toISOString(),
    freshness_confidence: "high",
    source: "wellfound",
    apply_url: url,
    snippet: "",
    salary: null,
  } as Job;
}

const page = (url: string, status: number) => ({ url, status, postings: 1, kept: 1 });

test("the leg turns browse-page URLs into verified jobs", async () => {
  const seen: Record<string, unknown> = {};
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"], location: "United States", freshness_hours: 24, exclude: ["intern"] },
    {
      discover: async (input) => {
        seen.discover = input;
        return {
          urls: ["https://wellfound.com/jobs/1-qa-engineer"],
          pages: [page("https://wellfound.com/role/r/qa-engineer", 200)],
          planned: [page("https://wellfound.com/role/r/qa-engineer", 200)].length,
          stopped: null,
        };
      },
      verify: async (input) => {
        seen.verify = input;
        return {
          jobs: [job("https://wellfound.com/jobs/1-qa-engineer")],
          rejected: [],
          warnings: [],
          meta: {
            submitted: 1,
            after_dedupe: 1,
            after_freshness: 1,
            after_liveness: 1,
            returned: 1,
            blocked: 0,
            blocked_rate_limited: 0,
            requests: 1,
            unverified_live: 0,
            unverified_rate_limited: 0,
            unverified_urls: [],
            elapsed_ms: 1,
          },
        };
      },
    },
  );

  assert.equal(result.jobs.length, 1);
  assert.equal(result.meta.jobs, 1);
  assert.equal(result.meta.urls_found, 1);
  assert.equal(result.meta.rate_limited, false);
  assert.deepEqual((seen.discover as { location: string }).location, "United States");
  const verify = seen.verify as {
    concurrency: number;
    limit: number;
    freshness_hours: number;
    exclude: string[];
    require_live: boolean;
  };
  // One host, so one at a time. Six-way is right for a mixed list and wrong here.
  assert.equal(verify.concurrency, WELLFOUND_VERIFY_CONCURRENCY);
  assert.equal(verify.concurrency, 1);
  // Not the caller's display limit: truncating here loses coverage silently.
  assert.equal(verify.limit, 1);
  assert.equal(verify.freshness_hours, 24);
  assert.deepEqual(verify.exclude, ["intern"]);
  assert.equal(verify.require_live, true);
});

// A 429 means Wellfound refused, not that Wellfound had nothing.
test("a rate-limited browse page is reported as partial coverage, not emptiness", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: [],
        pages: [page("https://wellfound.com/role/r/qa-engineer", 429)],
        planned: [page("https://wellfound.com/role/r/qa-engineer", 429)].length,
        stopped: null,
      }),
      verify: async () => {
        throw new Error("must not verify with no URLs");
      },
    },
  );
  assert.equal(result.jobs.length, 0);
  assert.equal(result.meta.rate_limited, true);
  assert.match(result.warnings.join(" "), /rate-limited/);
  assert.match(result.warnings.join(" "), /partial/);
});

test("a discovery failure warns and returns nothing, rather than throwing", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => {
        throw new Error("socket hang up");
      },
    },
  );
  assert.deepEqual(result.jobs, []);
  assert.match(result.warnings.join(" "), /socket hang up/);
  assert.match(result.warnings.join(" "), /other legs are unaffected/);
});

// Postings the host refused are retryable.
test("a verification failure never reports the postings closed", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [],
        planned: [].length,
        stopped: null,
      }),
      verify: async () => {
        throw new Error("429 Too Many Requests");
      },
    },
  );
  assert.deepEqual(result.jobs, []);
  assert.match(result.warnings.join(" "), /not closed; retry later/);
  assert.equal(result.meta.urls_found, 1);
});

test("the leg verifies at most its URL cap however many were discovered", async () => {
  let submitted = 0;
  await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: Array.from({ length: 250 }, (_, i) => `https://wellfound.com/jobs/${i}-qa`),
        pages: [],
        planned: 0,
        stopped: null,
      }),
      verify: async (input) => {
        submitted = input.urls.length;
        return {
          jobs: [],
          rejected: [],
          warnings: [],
          meta: {
            submitted,
            after_dedupe: 0,
            after_freshness: 0,
            after_liveness: 0,
            returned: 0,
            blocked: 0,
            blocked_rate_limited: 0,
            requests: 1,
            unverified_live: 0,
            unverified_rate_limited: 0,
            unverified_urls: [],
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  assert.equal(submitted, WELLFOUND_LEG_URL_CAP);
});

test("no roles means no requests at all", async () => {
  const result = await wellfoundLeg(
    { roles: [] },
    {
      discover: async () => ({ urls: [], pages: [], planned: [].length, stopped: null }),
      verify: async () => {
        throw new Error("must not verify");
      },
    },
  );
  assert.deepEqual(result.jobs, []);
});

// #73's first acceptance criterion, asserted where the sweep actually decides.
test("the sweep runs the Wellfound leg when sources is omitted", async () => {
  let ran = false;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], exhaustive: false },
    {
      catalog: [],
      vendorSearch: async () => ({
        jobs: [],
        boards: [],
        warnings: [],
        meta: {
          queries: 0,
          platforms: [],
          elapsed_ms: 0,
          exhausted: true,
          matched: 0,
          returned: 0,
          truncated: false,
          per_platform: {},
        },
      }),
      wellfoundLocation: "United States",
      wellfound: async (input) => {
        ran = true;
        assert.equal(input.location, "United States");
        return {
          jobs: [job("https://wellfound.com/jobs/1-qa")],
          warnings: ["a warning"],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 0,
            read: 0,
            stopped: null,
            failed: false,
            failure_reason: null,
            rate_limited: false,
            refused: 0,
            requests: 1,
            urls_found: 1,
            urls_verified: 1,
            unverified_live: 0,
            unverified_urls: [],
            jobs: 1,
            elapsed_ms: 1,
          },
        };
      },
    },
  );
  const jobs: Job[] = [];
  const warnings: string[] = [];
  await runner({ onJob: (j) => jobs.push(j), onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.equal(ran, true);
  assert.ok(jobs.some((j) => j.apply_url.includes("wellfound.com")));
  assert.ok(warnings.includes("a warning"), "leg warnings reach the sweep's warnings");
});

test("naming wellfound in sources runs the leg; excluding it skips the leg", async () => {
  for (const [sources, expected] of [
    [["wellfound"], true],
    [["greenhouse"], false],
  ] as const) {
    let ran = false;
    const runner = createSweepRunner(
      { roles: ["QA Engineer"], sources: [...sources], exhaustive: false },
      {
        catalog: [],
        vendorSearch: async () => ({
          jobs: [],
          boards: [],
          warnings: [],
          meta: {
            queries: 0,
            platforms: [],
            elapsed_ms: 0,
            exhausted: true,
            matched: 0,
            returned: 0,
            truncated: false,
            per_platform: {},
          },
        }),
        wellfound: async () => {
          ran = true;
          return {
            jobs: [],
            warnings: [],
            meta: {
              pages: [],
              unreachable: 0,
              planned: 0,
              read: 0,
              stopped: null,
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
              elapsed_ms: 0,
            },
          };
        },
      },
    );
    await runner({ onJob: () => {}, onProgress: () => {}, onWarning: () => {} });
    assert.equal(ran, expected, `sources ${JSON.stringify(sources)} runs the leg: ${expected}`);
    // And the registry agrees, so the two cannot drift apart.
    assert.equal(
      selectRoutes([...sources]).routes.some((r) => r.id === "wellfound-roles"),
      expected,
    );
  }
});

// find_jobs answers inside a host's request deadline, so the direct shape of the leg is deliberately smaller than the sweep's.
test("the direct search shape is bounded in pages, time and postings verified", async () => {
  const { WELLFOUND_DIRECT } = await import("../src/core/wellfoundLeg.js");
  assert.ok(WELLFOUND_DIRECT.max_pages <= 3, "a couple of browse pages, not twelve");
  assert.ok(WELLFOUND_DIRECT.budget_ms <= 8_000, "seconds, not the vendor budget over again");
  assert.ok(WELLFOUND_DIRECT.verify_cap <= 25, "a dozen postings read one at a time, not a hundred");

  let asked: { max_pages?: number; budget_ms?: number } = {};
  let verified = 0;
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"], ...WELLFOUND_DIRECT },
    {
      discover: async (input) => {
        asked = input;
        return {
          urls: Array.from({ length: 40 }, (_, i) => `https://wellfound.com/jobs/${i}-qa`),
          pages: [],
          planned: 0,
          stopped: null,
        };
      },
      verify: async (input) => {
        verified = input.urls.length;
        return {
          jobs: [],
          rejected: [],
          warnings: [],
          meta: {
            submitted: verified,
            after_dedupe: 0,
            after_freshness: 0,
            after_liveness: 0,
            returned: 0,
            blocked: 0,
            blocked_rate_limited: 0,
            requests: 1,
            unverified_live: 0,
            unverified_rate_limited: 0,
            unverified_urls: [],
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  assert.equal(asked.max_pages, WELLFOUND_DIRECT.max_pages);
  assert.equal(asked.budget_ms, WELLFOUND_DIRECT.budget_ms);
  assert.equal(verified, WELLFOUND_DIRECT.verify_cap);
  // Coverage traded away has to be said out loud, not left as a short list.
  assert.match(result.warnings.join(" "), /verified the first 12/);
});

test("find_jobs runs the leg by default and reports its metrics", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  const emptyProvider = { name: "stub", search: async () => [] };
  const sweep = (async () => ({
    jobs: [],
    warnings: [],
    meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
  })) as never;
  const vendorSearch = (async () => ({
    jobs: [],
    boards: [],
    warnings: [],
    meta: {
      queries: 0,
      platforms: [],
      elapsed_ms: 0,
      exhausted: true,
      matched: 0,
      returned: 0,
      truncated: false,
      per_platform: {},
    },
  })) as never;

  const result = await findJobs(
    { roles: ["QA Engineer"], full_sweep: false },
    {
      provider: emptyProvider as never,
      skipLiveness: true,
      sweep,
      vendorSearch,
      wellfound: async () => ({
        jobs: [job("https://wellfound.com/jobs/1-qa-engineer")],
        warnings: [],
        meta: {
          pages: [{ url: "p", status: 200, postings: 1, kept: 1 }],
          unreachable: 0,
          planned: 1,
          read: 1,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: true,
          refused: 0,
          requests: 1,
          urls_found: 3,
          urls_verified: 3,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 1,
          elapsed_ms: 5,
        },
      }),
    },
  );

  assert.ok(
    result.jobs.some((j) => j.apply_url.includes("wellfound.com")),
    "the leg's jobs reach the result",
  );
  assert.deepEqual(result.meta.wellfound, {
    pages_read: 1,
    urls_found: 3,
    jobs_found: 1,
    rate_limited: true,
    unverified_live: 0,
    requests: 1,
    elapsed_ms: 5,
  });
});

test("find_jobs skips the leg when sources excludes Wellfound", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  let ran = false;
  await findJobs(
    { roles: ["QA Engineer"], sources: ["greenhouse"], full_sweep: false, use_catalog: false },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      wellfound: async () => {
        ran = true;
        return {
          jobs: [],
          warnings: [],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 0,
            read: 0,
            stopped: null,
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
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  assert.equal(ran, false);
});

const remoteJob = (url: string, remote: boolean): Job => ({
  ...job(url),
  remote,
  workplace: remote ? "remote" : "onsite",
});

// P1 from review: the leg's jobs merge straight into the result, so a leg that ignores `remote` returns postings the caller excluded.
test("the leg applies remote: false, dropping remote postings", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"], remote: false },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [],
        planned: [].length,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [remoteJob("https://wellfound.com/jobs/1-qa", true), remoteJob("https://wellfound.com/jobs/2-qa", false)],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 2,
          after_freshness: 2,
          after_liveness: 2,
          returned: 2,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 0,
        },
      }),
    },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.apply_url),
    ["https://wellfound.com/jobs/2-qa"],
  );
  assert.equal(result.meta.jobs, 1, "the count reports what was kept, not what was read");
  assert.match(result.warnings.join(" "), /Dropped 1 Wellfound posting/);
});

test("the leg applies remote: true, dropping on-site postings", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"], remote: true },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [],
        planned: [].length,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [remoteJob("https://wellfound.com/jobs/1-qa", true), remoteJob("https://wellfound.com/jobs/2-qa", false)],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 2,
          after_freshness: 2,
          after_liveness: 2,
          returned: 2,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 0,
        },
      }),
    },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.apply_url),
    ["https://wellfound.com/jobs/1-qa"],
  );
});

test("omitting remote keeps both", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [],
        planned: [].length,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [remoteJob("https://wellfound.com/jobs/1-qa", true), remoteJob("https://wellfound.com/jobs/2-qa", false)],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 2,
          after_freshness: 2,
          after_liveness: 2,
          returned: 2,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 0,
        },
      }),
    },
  );
  assert.equal(result.jobs.length, 2);
  assert.equal(result.warnings.join(" ").includes("Dropped"), false);
});

test("find_jobs passes remote down to the leg", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");
  let asked: boolean | undefined = undefined;
  await findJobs(
    { roles: ["QA Engineer"], remote: false, full_sweep: false, use_catalog: false },
    {
      provider: { name: "stub", search: async () => [] } as never,
      skipLiveness: true,
      wellfound: async (input) => {
        asked = input.remote;
        return {
          jobs: [],
          warnings: [],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 0,
            read: 0,
            stopped: null,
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
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  assert.equal(asked, false);
});

test("the sweep passes remote down to the leg", async () => {
  let asked: boolean | undefined = undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], remote: true, exhaustive: false },
    {
      catalog: [],
      wellfound: async (input) => {
        asked = input.remote;
        return {
          jobs: [],
          warnings: [],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 0,
            read: 0,
            stopped: null,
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
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: () => {} });
  assert.equal(asked, true);
});

// P1 from review: discoverWellfound records a failed request as status 0 and returns normally, so an outage looked exactly like a platform with no jobs.
test("browse pages that never answered are reported, not read as an empty platform", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: [],
        pages: [page("https://wellfound.com/role/r/qa-engineer", 0), page("https://wellfound.com/role/r/sdet", 0)],
        planned: [page("https://wellfound.com/role/r/qa-engineer", 0), page("https://wellfound.com/role/r/sdet", 0)]
          .length,
        stopped: null,
      }),
      verify: async () => {
        throw new Error("must not verify with no URLs");
      },
    },
  );
  assert.equal(result.meta.unreachable, 2);
  assert.equal(result.meta.failed, true);
  assert.match(result.warnings.join(" "), /could not be reached at all/);
  assert.match(result.warnings.join(" "), /not the same as Wellfound having nothing/);
});

test("some pages unreachable is partial coverage, not a failure", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: [],
        pages: [page("a", 200), page("b", 0)],
        planned: [page("a", 200), page("b", 0)].length,
        stopped: null,
      }),
      verify: async () => {
        throw new Error("must not verify with no URLs");
      },
    },
  );
  assert.equal(result.meta.unreachable, 1);
  assert.equal(result.meta.failed, false);
  assert.match(result.warnings.join(" "), /partial rather than the whole/);
});

test("the sweep marks a total Wellfound outage failed, not complete", async () => {
  let state: string | undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: ["unreachable"],
        meta: {
          pages: [page("a", 0)],
          unreachable: 1,
          planned: 1,
          read: 1,
          stopped: null,
          failed: true,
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
      if (leg === "wellfound-roles" && update.state) state = update.state;
    },
  });
  assert.equal(state, "failed");
});

test("the sweep caps the leg when only some pages were unreachable", async () => {
  let state: string | undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [page("a", 200), page("b", 0)],
          unreachable: 1,
          planned: 2,
          read: 2,
          stopped: null,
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
      if (leg === "wellfound-roles" && update.state) state = update.state;
    },
  });
  assert.equal(state, "capped");
});

// P2 from review: the registry published the opposite of runtime behaviour.
test("the registry says the Wellfound leg applies remote, because it does", async () => {
  const { routeById } = await import("../src/core/routeRegistry.js");
  const { legFilterContracts } = await import("../src/core/sweepFilterContract.js");
  const route = routeById("wellfound-roles")!;
  for (const filter of ["roles", "location", "remote", "freshness_hours", "exclude"]) {
    assert.ok(route.filters.includes(filter as never), `the route declares ${filter}`);
  }
  const leg = legFilterContracts(undefined).find((l) => l.leg === "wellfound-roles")!;
  assert.ok(leg.applies.includes("remote"));
  assert.ok(!leg.not_applied.includes("remote"));
});

// P1 from review: failure was inferred only from status-0 pages, so a leg that never reached a page, and one that read pages then could not verify any of them, both reported failed: false and were marked complete.
test("a discovery that threw is failed, not an empty platform", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => {
        throw new Error("socket hang up");
      },
    },
  );
  assert.equal(result.meta.failed, true, "nothing was read at all");
  assert.equal(result.meta.pages.length, 0);
});

test("a verification that threw is failed, even after pages read fine", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => {
        throw new Error("429 Too Many Requests");
      },
    },
  );
  assert.equal(result.meta.failed, true, "the leg produced nothing");
  assert.match(result.warnings.join(" "), /not closed; retry later/);
});

// A 403 is the host answering with a refusal, not a page that was read.
test("a non-429 error status counts as unreachable, not as a successful read", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({ urls: [], pages: [page("a", 403), page("b", 500)], planned: 2, stopped: null }),
      verify: async () => {
        throw new Error("must not verify");
      },
    },
  );
  assert.equal(result.meta.unreachable, 2);
  assert.equal(result.meta.failed, true);
});

test("a 429 is still rate limiting rather than unreachable", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({ urls: [], pages: [page("a", 429)], planned: 1, stopped: "rate_limit" }),
      verify: async () => {
        throw new Error("must not verify");
      },
    },
  );
  assert.equal(result.meta.unreachable, 0);
  assert.equal(result.meta.failed, false);
  assert.equal(result.meta.rate_limited, true);
});

test("the sweep marks each of those failure paths failed, not complete", async () => {
  const metas: Array<WellfoundLegResult["meta"]> = [
    {
      pages: [],
      unreachable: 0,
      planned: 0,
      read: 0,
      stopped: null,
      failed: true,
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
    {
      pages: [page("a", 200)],
      unreachable: 0,
      planned: 1,
      read: 1,
      stopped: null,
      failed: true,
      failure_reason: null,
      rate_limited: false,
      refused: 0,
      requests: 1,
      urls_found: 1,
      urls_verified: 1,
      unverified_live: 0,
      unverified_urls: [],
      jobs: 0,
      elapsed_ms: 1,
    },
  ];
  for (const meta of metas) {
    let state: string | undefined;
    const runner = createSweepRunner(
      { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
      { catalog: [], wellfound: async () => ({ jobs: [], warnings: [], meta }) },
    );
    await runner({
      onJob: () => {},
      onProgress: () => {},
      onWarning: () => {},
      onLeg: (leg, _l, update) => {
        if (leg === "wellfound-roles" && update.state) state = update.state;
      },
    });
    assert.equal(state, "failed");
  }
});

// P2 from review: the contract said the browse leg applies a location term while production built the runner without one.
test("a full sweep threads location into the Wellfound leg", async () => {
  const { startFullSweep } = await import("../src/core/sweepRunner.js");
  const { resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();
  let asked: string | undefined = "unset";
  startFullSweep(
    { roles: ["QA Engineer"], location: "Austin, TX" },
    {
      catalog: [],
      vendorSearch: (async () => ({
        jobs: [],
        boards: [],
        warnings: [],
        meta: {
          queries: 0,
          platforms: [],
          elapsed_ms: 0,
          exhausted: true,
          matched: 0,
          returned: 0,
          truncated: false,
          per_platform: {},
        },
      })) as never,
      boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
      wellfound: async (input) => {
        asked = input.location;
        return {
          jobs: [],
          warnings: [],
          meta: {
            pages: [],
            unreachable: 0,
            planned: 0,
            read: 0,
            stopped: null,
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
            elapsed_ms: 0,
          },
        };
      },
    },
  );
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(asked, "Austin, TX");
  resetSweeps();
});

// P1 from review: location lived in a runner closure, so it was absent from the stored input and from the equivalent-sweep key — an Austin sweep and a New York sweep coalesced, and the second caller got Austin's Wellfound results.
test("sweeps that differ only by location are different sweeps", async () => {
  const { sweepInputFromFindJobs } = await import("../src/core/sweepRunner.js");
  const { startFullSweep } = await import("../src/core/sweepRunner.js");
  const { findEquivalentRunningSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();

  const austin = sweepInputFromFindJobs({ roles: ["QA Engineer"], location: "Austin" });
  const newYork = sweepInputFromFindJobs({ roles: ["QA Engineer"], location: "New York" });
  assert.equal(austin.location, "Austin", "location reaches the stored input");
  assert.equal(newYork.location, "New York");

  const stub = {
    catalog: [],
    vendorSearch: (async () => ({
      jobs: [],
      boards: [],
      warnings: [],
      meta: {
        queries: 0,
        platforms: [],
        elapsed_ms: 0,
        exhausted: true,
        matched: 0,
        returned: 0,
        truncated: false,
        per_platform: {},
      },
    })) as never,
    boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
    wellfound: async () => ({
      jobs: [],
      warnings: [],
      meta: {
        pages: [],
        unreachable: 0,
        planned: 0,
        read: 0,
        stopped: null,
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
        elapsed_ms: 0,
      },
    }),
  };

  const first = startFullSweep({ roles: ["QA Engineer"], location: "Austin" }, stub);
  assert.equal(findEquivalentRunningSweep(newYork), null, "New York is not Austin's sweep");
  assert.notEqual(findEquivalentRunningSweep(austin), null, "the same location does still coalesce");
  assert.ok(first.id);
  resetSweeps();
});

// P1 from review: a verification rate limit resolves with rejected URLs and a warning rather than throwing, so the leg reported completion even when every discovered posting was blocked.
test("verification blocked on every posting is not a complete leg", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [],
        rejected: [
          {
            url: "https://wellfound.com/jobs/1-qa",
            reason: "the host rate-limited or blocked the request; try again later",
          },
        ],
        warnings: ["1 posting(s) could not be read because the host rate-limited the request."],
        meta: {
          submitted: 1,
          after_dedupe: 0,
          after_freshness: 0,
          after_liveness: 0,
          returned: 0,
          blocked: 1,
          blocked_rate_limited: 1,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.rate_limited, true, "the host refused, it did not answer emptily");
  assert.equal(result.meta.failed, true, "nothing came back at all");
});

test("verification blocked on some postings is rate-limited but not failed", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [job("https://wellfound.com/jobs/2-qa")],
        rejected: [{ url: "https://wellfound.com/jobs/1-qa", reason: "blocked" }],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 1,
          blocked_rate_limited: 1,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.rate_limited, true);
  assert.equal(result.meta.failed, false, "one posting still came back");
});

test("the sweep caps a leg whose verification was partly blocked", async () => {
  let state: string | undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [page("a", 200)],
          unreachable: 0,
          planned: 1,
          read: 1,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: true,
          refused: 0,
          requests: 1,
          urls_found: 2,
          urls_verified: 2,
          unverified_live: 0,
          unverified_urls: [],
          jobs: 1,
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
      if (leg === "wellfound-roles" && update.state) state = update.state;
    },
  });
  assert.equal(state, "capped");
});

// P2 from review: `jobs` is already reduced by freshness, exclusions and liveness, so comparing blocked against it called a filtered-empty run a host outage.
test("one blocked posting and one filtered-out read is not a failed leg", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [],
        rejected: [
          {
            url: "https://wellfound.com/jobs/1-qa",
            reason: "the host rate-limited or blocked the request; try again later",
          },
          { url: "https://wellfound.com/jobs/2-qa", reason: "posted before the 24h window" },
        ],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 1,
          after_freshness: 0,
          after_liveness: 0,
          returned: 0,
          blocked: 1,
          blocked_rate_limited: 1,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.rate_limited, true, "one posting really was rate-limited");
  assert.equal(result.meta.failed, false, "the other was read fine and simply did not match");
});

// P1 from review: deep_sweep exposes widen_roles and it changes which titles match, so two sweeps differing only by it coalesced into one.
test("sweeps that differ only by widen_roles are different sweeps", async () => {
  const { startSweep, findEquivalentRunningSweep, resetSweeps } = await import("../src/core/sweepJobs.js");
  resetSweeps();

  const base = { roles: ["QA Engineer"], exhaustive: true, concurrency: 8 };
  const narrow = { ...base, widen_roles: false };
  const widened = { ...base, widen_roles: true };
  // Never resolves, so the sweep stays running and remains a coalescing candidate.
  const pending = (() => new Promise<never>(() => {})) as never;

  startSweep(narrow, pending);
  assert.equal(findEquivalentRunningSweep(widened), null, "a widened sweep is not the narrow one");
  assert.notEqual(findEquivalentRunningSweep(narrow), null, "the same breadth still coalesces");
  resetSweeps();

  startSweep(widened, pending);
  assert.equal(findEquivalentRunningSweep(narrow), null, "and the reverse direction too");
  assert.notEqual(findEquivalentRunningSweep(widened), null, "while the widened one coalesces with itself");
  resetSweeps();
});

// P2 from review: rate_limited means a 429 stopped the browse pages, so a 403 during verification must cap the leg on its own reason rather than borrowing that one.
test("a refused liveness check caps the leg without claiming a browse rate limit", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [job("https://wellfound.com/jobs/1-qa")],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 1,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 1,
          unverified_rate_limited: 0,
          unverified_urls: ["https://wellfound.com/jobs/1-qa"],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.unverified_live, 1, "the refusal is carried, not dropped");
  assert.equal(result.meta.rate_limited, false, "but nothing rate-limited the browse pages");
  assert.equal(result.meta.failed, false, "a posting did come back");
});

// P2 from review: the count was taken before the remote filter, so a refused posting this leg then dropped was still reported as unverified.
test("a refused posting the remote filter drops is not counted as unverified", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"], remote: false },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [{ ...job("https://wellfound.com/jobs/1-qa"), remote: true }],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 1,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 1,
          unverified_rate_limited: 0,
          unverified_urls: ["https://wellfound.com/jobs/1-qa"],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.jobs.length, 0, "the remote filter dropped it");
  assert.equal(result.meta.unverified_live, 0, "so there is nothing left for the caller to distrust");
  assert.deepEqual(result.meta.unverified_urls, []);
});

// P2 from review: unverified_live must cap the leg on its own reason, with a detail that does not blame a browse rate limit that never happened.
test("the sweep caps the leg for a refused liveness check, with its own reason", async () => {
  let state: string | undefined;
  let detail: string | undefined;
  let rateLimited: boolean | undefined;
  let requests: number | undefined;
  const runner = createSweepRunner(
    { roles: ["QA Engineer"], sources: ["wellfound"], exhaustive: false },
    {
      catalog: [],
      wellfound: async () => ({
        jobs: [],
        warnings: [],
        meta: {
          pages: [page("a", 200)],
          unreachable: 0,
          planned: 1,
          read: 1,
          stopped: null,
          failed: false,
          failure_reason: null,
          rate_limited: false,
          refused: 0,
          requests: 3,
          urls_found: 1,
          urls_verified: 1,
          unverified_live: 1,
          unverified_urls: ["https://wellfound.com/jobs/1-qa"],
          jobs: 1,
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
      if (leg !== "wellfound-roles") return;
      if (update.state) state = update.state;
      if (update.detail) detail = update.detail;
      if (update.rate_limited !== undefined) rateLimited = update.rate_limited;
      if (update.requests !== undefined) requests = update.requests;
    },
  });
  assert.equal(state, "capped", "an unconfirmed posting is not a complete leg");
  assert.equal(requests, 3, "the runner reports the leg's real request count, not one per URL");
  assert.equal(rateLimited, false, "and nothing rate-limited the browse pages");
  assert.match(detail ?? "", /without a liveness check/);
  assert.ok(!/rate-limited the browse pages/.test(detail ?? ""), "the wrong reason is not borrowed");
});

// P1 from review: enrich() swallowed TransientError, and a URL-only Wellfound candidate then fell back to a titleless job that was discarded before any liveness logic saw it.
test("a 5xx during enrichment is a refusal, not an empty leg", async () => {
  const { verifyJobs } = await import("../src/core/verifyJobs.js");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    return { status: 503, ok: false, url, text: async () => "", json: async () => ({}) } as Response;
  }) as typeof fetch;
  try {
    const verified = await verifyJobs({ urls: ["https://wellfound.com/jobs/1-qa"] });
    assert.equal(verified.meta.blocked, 1, "a 503 is the host failing, not a page with no job on it");
    assert.equal(verified.meta.blocked_rate_limited, 0, "and it is not rate limiting");
  } finally {
    globalThis.fetch = realFetch;
  }
});

// P2 from review: folding every blocked enrichment into rate_limited made a posting-page 403 report as a browse-page rate limit.
test("a posting-page refusal is not reported as a browse rate limit", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa", "https://wellfound.com/jobs/2-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [job("https://wellfound.com/jobs/2-qa")],
        rejected: [
          { url: "https://wellfound.com/jobs/1-qa", reason: "the host refused or failed the request; try again later" },
        ],
        warnings: [],
        meta: {
          submitted: 2,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 1,
          blocked_rate_limited: 0,
          requests: 3,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.rate_limited, false, "a 403 rate-limited nothing");
  assert.equal(result.meta.refused, 1, "but it is still a refusal the caller must see");
  assert.equal(result.meta.failed, false, "and one posting came back");
});

// P2 from review: a total verification refusal said "no browse page could be reached", despite the browse pages reading fine.
test("a total posting-page refusal names verification, not the browse pages", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [],
        rejected: [
          { url: "https://wellfound.com/jobs/1-qa", reason: "the host refused or failed the request; try again later" },
        ],
        warnings: [],
        meta: {
          submitted: 1,
          after_dedupe: 0,
          after_freshness: 0,
          after_liveness: 0,
          returned: 0,
          blocked: 1,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.failed, true);
  assert.equal(result.meta.failure_reason, "verification", "the browse pages read fine");
  assert.equal(result.meta.unreachable, 0, "and none of them was unreachable");
});

// P2 from review: requests counted each verified URL once, though enrichment and the liveness check each issue one.
test("the leg reports the requests it actually made", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => ({
        urls: ["https://wellfound.com/jobs/1-qa"],
        pages: [page("a", 200)],
        planned: 1,
        stopped: null,
      }),
      verify: async () => ({
        jobs: [job("https://wellfound.com/jobs/1-qa")],
        rejected: [],
        warnings: [],
        // One enrichment fetch plus one liveness fetch.
        meta: {
          submitted: 1,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 2,
          unverified_live: 0,
          unverified_rate_limited: 0,
          unverified_urls: [],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.requests, 3, "one browse page and two posting fetches, not two");
});

const discovered = (urls: string[]) => ({
  urls,
  pages: [page("https://wellfound.com/role/r/qa-engineer", 200)],
  planned: 1,
  stopped: null,
});

// P1 from review: the catch returned failed with a null reason, so the sweep reported browse pages it had in fact read fine.
test("a thrown verifier names verification as the stage that failed", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => discovered(["https://wellfound.com/jobs/1-qa"]),
      verify: async () => {
        throw new Error("verifier exploded");
      },
    },
  );
  assert.equal(result.meta.failed, true);
  assert.equal(result.meta.failure_reason, "verification");
});

test("a thrown discovery names the browse pages as the stage that failed", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => {
        throw new Error("discovery exploded");
      },
    },
  );
  assert.equal(result.meta.failed, true);
  assert.equal(result.meta.failure_reason, "browse-pages");
});

// P2 from review: a 429 during the liveness check is the host throttling this leg, and reporting rate_limited false contradicted the field.
test("a rate-limited liveness check sets rate_limited", async () => {
  const result = await wellfoundLeg(
    { roles: ["QA Engineer"] },
    {
      discover: async () => discovered(["https://wellfound.com/jobs/1-qa"]),
      verify: async () => ({
        jobs: [job("https://wellfound.com/jobs/1-qa")],
        rejected: [],
        warnings: [],
        meta: {
          submitted: 1,
          after_dedupe: 1,
          after_freshness: 1,
          after_liveness: 1,
          returned: 1,
          blocked: 0,
          blocked_rate_limited: 0,
          requests: 1,
          unverified_live: 1,
          unverified_rate_limited: 1,
          unverified_urls: ["https://wellfound.com/jobs/1-qa"],
          elapsed_ms: 1,
        },
      }),
    },
  );
  assert.equal(result.meta.unverified_live, 1);
  assert.equal(result.meta.rate_limited, true);
});
