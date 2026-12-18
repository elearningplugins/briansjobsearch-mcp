import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { findJobs } from "../src/core/findJobs.js";
import { FallbackProvider } from "../src/providers/fallback.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import { currentDeadline, withAbortSignal, withDeadline } from "../src/core/deadline.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { sweepResultsStructured } from "../src/mcp/sweepResultsResponse.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { Job } from "../src/core/types.js";
import type { SweepView } from "../src/core/sweepJobs.js";

/** Regression tests from the December 2026 pre-publication review, findings 10, 11, 12, 13, 17, 18 and 21. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
});

const sample: Job = {
  id: "s1",
  title: "Engineer",
  company: "Example",
  location: "Remote",
  remote: true,
  posted_at: new Date().toISOString(),
  freshness_confidence: "high",
  source: "greenhouse",
  apply_url: "https://example.org/jobs/1",
  snippet: "",
  salary: null,
};

test("an empty foreground search still returns the background sweep's id as data", async () => {
  const result = await findJobs(
    { roles: ["Engineer"], sources: ["greenhouse"], full_sweep: true },
    {
      provider: { name: "fixture", search: async () => [] },
      startFullSweep: () => ({ id: "sweep-1", status: "running" }),
    },
  );
  assert.equal(result.meta.sweep?.id, "sweep-1");
});

test("a search provider outage is reported as an outage, not as zero matching jobs", async () => {
  const provider = new FallbackProvider([
    {
      name: "fixture",
      search: async () => {
        throw new Error("offline");
      },
    },
  ]);
  const result = await findJobs({ roles: ["Engineer"], sources: ["greenhouse"], use_catalog: false }, { provider });
  assert.ok(
    result.warnings.some((w) => /did not complete|failed/i.test(w)),
    result.warnings.join(" | "),
  );
  assert.ok(!result.warnings.some((w) => /^No postings matched this search/.test(w)), result.warnings.join(" | "));
});

test("a fallback chain whose every provider errors rethrows instead of answering empty", async () => {
  const provider = new FallbackProvider([
    {
      name: "a",
      search: async () => {
        throw new Error("down");
      },
    },
  ]);
  await assert.rejects(provider.search({ query: "x", source: "greenhouse" } as never), /down/);
});

test("a fallback provider that answered empty is still an answer", async () => {
  const provider = new FallbackProvider([{ name: "a", search: async () => [] }]);
  assert.deepEqual(await provider.search({ query: "x", source: "greenhouse" } as never), []);
});

test("a sweep whose only catalog page failed does not call its catalog leg complete", async () => {
  const row: CatalogRow = { name: "Example", source: "greenhouse", token: "onlypage", industry: "", country: "" };
  const store = new InMemorySweepStore();
  const input = { roles: ["Engineer"], sources: ["greenhouse"], exhaustive: true };
  const handle = store.start(
    input,
    createSweepRunner(input, {
      catalog: [row],
      expand: async () => {
        throw new Error("page unavailable");
      },
    }),
  );
  const view = () => {
    const found = store.lookup(handle.id);
    return "view" in found ? found.view : undefined;
  };
  for (let i = 0; i < 20 && view()?.status === "running"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const leg = view()?.meta.legs?.find((l) => l.leg === "catalog");
  assert.notEqual(leg?.state, "complete", JSON.stringify(leg));
});

test("a nested budget still sees its caller's cancellation", async () => {
  const caller = new AbortController();
  await withAbortSignal(caller.signal, () =>
    withDeadline(200, async () => {
      caller.abort();
      assert.equal(currentDeadline()?.aborted, true);
    }),
  );
});

test("a nested cancellation still sees the outer budget expire", async () => {
  const inner = new AbortController();
  await withDeadline(5, () =>
    withAbortSignal(inner.signal, async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(currentDeadline()?.aborted, true);
    }),
  );
});

test("verify_jobs applies its 100-URL limit before resolving any host", async (t) => {
  let lookups = 0;
  setDnsLookupForTests(async () => {
    lookups++;
    return { address: "93.184.216.34" };
  });
  t.mock.method(globalThis, "fetch", async () => new Response("<html></html>"));
  await verifyJobs({
    urls: Array.from({ length: 102 }, (_, i) => `https://example.org/jobs/${i}`),
    require_live: false,
  });
  assert.ok(lookups <= 100, `${lookups} lookups`);
});

test("a first job too large for the page never advances the cursor past jobs not yet seen", () => {
  const view = {
    id: "big",
    status: "done",
    cursors: [0, 1],
    next_cursor: 2,
    jobs: [{ ...sample, snippet: "x".repeat(4000) }, sample],
    meta: {},
    warnings: [],
  } as unknown as SweepView;
  const result = sweepResultsStructured(view, { max_bytes: 1000, next_step: "Finished" });
  const next = "structuredContent" in result ? (result.structuredContent as { next_cursor?: number }).next_cursor : 0;
  assert.ok(("isError" in result && result.isError) || next === 0, JSON.stringify(result).slice(0, 300));
});

test("one malformed record does not drop the rest of its board", async () => {
  const posted = new Date().toISOString();
  globalThis.fetch = (async () =>
    Response.json({
      jobs: [
        {
          id: 1,
          title: "QA Engineer",
          company_name: 12345,
          absolute_url: "https://job-boards.greenhouse.io/mixed/jobs/1",
          first_published: posted,
        },
        {
          id: 2,
          title: "QA Engineer II",
          company_name: "Mixed Co",
          absolute_url: "https://job-boards.greenhouse.io/mixed/jobs/2",
          first_published: posted,
        },
      ],
    })) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "greenhouse", token: "mixed" }], roles: ["QA Engineer"] });
  assert.ok(
    result.jobs.some((j) => j.apply_url.endsWith("/jobs/2")),
    `jobs: ${result.jobs.map((j) => j.apply_url).join(", ")} warnings: ${result.warnings.join(" | ")}`,
  );
});

test("a board that could not be read is never summed up as having no matching postings", async () => {
  globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "greenhouse", token: "unreadable" }],
    roles: ["QA Engineer"],
  });
  assert.equal(result.jobs.length, 0);
  assert.ok(!result.warnings.some((w) => /matched the requested freshness/.test(w)), result.warnings.join(" | "));
  assert.ok(
    result.warnings.some((w) => /could be read|not evidence/.test(w)),
    result.warnings.join(" | "),
  );
});
