import test from "node:test";
import assert from "node:assert/strict";

import { createSweepRunner, startFullSweep, sweepInputFromFindJobs } from "../src/core/sweepRunner.js";

test("full sweep input widens roles broadly and documents the filter contract", () => {
  const sweep = sweepInputFromFindJobs({
    roles: ["QA"],
    freshness_hours: 24,
    sources: ["greenhouse"],
    seniority: "senior",
    keywords: ["playwright"],
  });
  assert.ok(sweep.roles.includes("Test Engineer"));
  assert.ok(sweep.roles.includes("Software Engineer in Test"));
  assert.equal(sweep.role_breadth, "broad");
  assert.equal(sweep.widen_roles, false);
  assert.deepEqual(sweep.sources, ["greenhouse"]);
  assert.ok(sweep.filter_contract);
  assert.equal(sweep.filter_contract!.applies.freshness_hours, 24);
  assert.ok(sweep.filter_contract!.not_applied.includes("seniority"));
  assert.ok(sweep.filter_contract!.not_applied.includes("keywords"));
});

test("startFullSweep rejects whitespace-only roles", () => {
  const handle = startFullSweep({ roles: ["   ", "\t"] });
  assert.equal(handle.status, "rejected");
  assert.match(handle.rejection_reason ?? "", /No roles were provided/);
  assert.equal(handle.id, "");
});

test("createSweepRunner throws when the abort signal is already set", async () => {
  const runner = createSweepRunner({ roles: ["QA Engineer"], sources: ["greenhouse"] });
  const ac = new AbortController();
  ac.abort(new Error("cancelled"));
  await assert.rejects(() => runner({ onJob: () => {}, onProgress: () => {}, signal: ac.signal }), /cancelled/);
});

test("createSweepRunner returns catalog sweep board counts", async () => {
  const catalog = [
    { source: "greenhouse" as const, token: "acme", name: "Acme", industry: "", country: "" },
    { source: "greenhouse" as const, token: "beta", name: "Beta", industry: "", country: "" },
  ];
  const runner = createSweepRunner(
    {
      roles: ["QA Engineer"],
      sources: ["greenhouse"],
      exhaustive: true,
    },
    {
      catalog,
      expand: async () => ({ jobs: [], warnings: [] }),
    },
  );
  const result = await runner({
    onJob: () => {},
    onProgress: () => {},
    signal: undefined,
  });
  assert.equal(result.boards_read, 2);
  assert.equal(result.slice_total, 2);
});

test("a failed cross-company index leg is a warning, not silence", async (t) => {
  // This is the leg that makes a sweep feel fast: two platforms answering for
  // every company on them in one request. When it fails the run does not fail —
  // it goes quiet for as long as the catalog takes to reach a match, which is
  // the "ran for two hours and found nothing" report this answers. Logged at
  // debug, the one observable difference between "working" and "the fast path
  // is gone" was invisible to everyone watching.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async () => {
    throw new Error("smartrecruiters said no");
  }) as unknown as typeof fetch;

  const runner = createSweepRunner({
    roles: ["QA Engineer"],
    sources: ["smartrecruiters"],
    budget_ms: 1,
    limit: 1,
  });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });

  const text = warnings.join(" ");
  // vendorSearch does not throw when a platform refuses it: it returns the
  // failure as a warning and an empty list. Both halves have to reach the
  // caller — the platform's own message, and what losing it costs.
  assert.match(text, /SmartRecruiters search for .* failed/);
  assert.match(text, /cross-company index leg \(smartrecruiters\) returned nothing/);
  assert.match(text, /first result to take much longer/);
});

test("a source filter that covers no index platform says the fast leg is gone", async () => {
  // "greenhouse, lever, ashby" is the most natural request a job seeker makes,
  // and it silently removes the two platforms that answer for every company on
  // them in one request. There is no failure to report, which is exactly why
  // it needed saying: the run is a cold catalog crawl from the first second.
  const runner = createSweepRunner({
    roles: ["QA Engineer"],
    sources: ["greenhouse", "lever", "ashby"],
    budget_ms: 1,
    limit: 1,
  });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.match(warnings.join(" "), /No cross-company index covers greenhouse, lever, ashby/);
});

test("no such warning when the caller named no sources at all", async (t) => {
  // The default covers both index platforms, so there is nothing to say.
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  const runner = createSweepRunner({ roles: ["QA Engineer"], budget_ms: 1, limit: 1 });
  const warnings: string[] = [];
  await runner({ onJob: () => {}, onProgress: () => {}, onWarning: (w) => warnings.push(w) });
  assert.equal(/No cross-company index covers/.test(warnings.join(" ")), false);
});

/** End-to-end test 2026-12-24, bug 2: a US sweep's report opened with Bengaluru, Gurgaon, Pune and Vietnam. */
test("a sweep with a country or location leaves out jobs stated to be in another country", async () => {
  const job = (id: string, location: string, remote = false) => ({
    id,
    title: "Software Engineer",
    company: "Acme",
    location,
    remote,
    posted_at: null,
    freshness_confidence: "low",
    source: "greenhouse",
    apply_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    snippet: "",
    salary: null,
  });
  const emitted = [
    job("1", "Bengaluru, Karnataka, India"),
    job("2", "Austin, TX"),
    job("3", ""),
    job("4", "Remote - Vietnam", true),
    job("5", "Remote", true),
    job("6", "New York, NY, United States"),
  ];
  for (const scope of [{ country: "united states" }, { location: "United States" }]) {
    const kept: string[] = [];
    const warnings: string[] = [];
    const runner = createSweepRunner(
      { roles: ["Software Engineer"], sources: ["greenhouse"], ...scope },
      {
        sweep: (async (_input: unknown, _catalog: unknown, deps: { onJob: (j: unknown) => void }) => {
          for (const j of emitted) deps.onJob(j);
          return { jobs: emitted, meta: { boards_read: 1, slice_total: 1, exhausted: true } };
        }) as never,
      },
    );
    await runner({ onJob: (j) => kept.push(j.id), onProgress: () => {}, onWarning: (w) => warnings.push(w) });
    assert.deepEqual(kept, ["2", "3", "5", "6"], JSON.stringify(scope));
    assert.ok(
      warnings.some((w) => /Left out 2 job\(s\) stated to be in another country/.test(w)),
      warnings.join("\n"),
    );
  }
});

/** Review of the end-to-end fixes: "Remote" or "Remote, US" as the location let Bangalore through, and real US places read as Israel or Morocco were dropped. */
test("a remote location still filters by country, and US places with odd shapes stay", async () => {
  const job = (id: string, location: string, remote = false) => ({
    id,
    title: "Software Engineer",
    company: "Acme",
    location,
    remote,
    posted_at: null,
    freshness_confidence: "low",
    source: "greenhouse",
    apply_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    snippet: "",
    salary: null,
  });
  const emitted = [
    job("1", "Bangalore, India"),
    job("2", "Remote - India", true),
    job("3", "Chicago, Chicago, IL"),
    job("4", "US, Boston, MA"),
    job("5", "Remote (United States | Canada)", true),
    job("6", "Remote", true),
  ];
  for (const scope of [
    { country: "US", location: "Remote" },
    { country: "US", location: "Remote, US" },
    { location: "Remote, US" },
  ]) {
    const kept: string[] = [];
    const runner = createSweepRunner(
      { roles: ["Software Engineer"], sources: ["greenhouse"], ...scope },
      {
        sweep: (async (_input: unknown, _catalog: unknown, deps: { onJob: (j: unknown) => void }) => {
          for (const j of emitted) deps.onJob(j);
          return { jobs: emitted, meta: { boards_read: 1, slice_total: 1, exhausted: true } };
        }) as never,
      },
    );
    await runner({ onJob: (j) => kept.push(j.id), onProgress: () => {}, onWarning: () => {} });
    assert.deepEqual(kept, ["3", "4", "5", "6"], JSON.stringify(scope));
  }
});

test("the filter contract says a sweep applies its location as a country", () => {
  const sweep = sweepInputFromFindJobs({ roles: ["QA"], location: "United States" });
  assert.equal(sweep.filter_contract!.not_applied.includes("location"), false);
  assert.equal(sweep.filter_contract!.applies.location, "United States");
});
