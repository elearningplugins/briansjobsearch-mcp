import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { enrichGreenhouse } from "../src/enrich/greenhouse.js";
import { renderReport } from "../src/report/html.js";
import type { CatalogRow } from "../src/core/catalog.js";
import { urlOf } from "./helpers/urlOf.js";

/** Regression tests from the December 2026 pre-publication review, findings 7, 8, 9, 14, 15 and 19. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const now = () => new Date().toISOString();

test("a second Ashby opening with the same title keeps its own pay, not the first one's", async () => {
  const jobs = ["Seattle", "Boston"].map((location, i) => ({
    title: "Manager",
    location,
    jobUrl: `https://jobs.ashbyhq.com/samepay/${i}`,
    publishedAt: now(),
    ...(i === 0 ? { compensation: { scrapeableCompensationSalarySummary: "$100,000 - $130,000" } } : {}),
  }));
  globalThis.fetch = (async () => Response.json({ jobs })) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "ashby", token: "samepay" }] });
  assert.equal(result.jobs.find((j) => j.location === "Seattle")?.salary, "$100,000 - $130,000");
  assert.equal(result.jobs.find((j) => j.location === "Boston")?.salary, null);
});

test("a Workday posting whose detail page dates it outside the window is dropped", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    Response.json(
      urlOf(input).endsWith("/jobs")
        ? {
            total: 1,
            jobPostings: [{ title: "Engineer", externalPath: "/job/London/Engineer_R1", postedOn: "Posted Today" }],
          }
        : { jobPostingInfo: { startDate: "2020-01-01" } },
    )) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "staledetail.wd1/Careers" }],
    freshness_hours: 24,
    include_undated: false,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.posted_at),
    [],
  );
});

test("a vendor posting dated years ahead is never high confidence", async () => {
  let calls = 0;
  const result = await vendorSearch(
    { roles: ["Engineer"], sources: ["smartrecruiters"], widen_roles: false },
    {
      fetch: async () =>
        calls++
          ? { content: [] }
          : {
              content: [
                {
                  name: "Engineer",
                  company: { identifier: "futureco" },
                  releasedDate: "2099-01-01T00:00:00Z",
                  applyUrl: "https://jobs.smartrecruiters.com/futureco/123456",
                },
              ],
            },
      record: () => undefined,
    },
  );
  assert.ok(!result.jobs.some((j) => j.freshness_confidence === "high"));
});

test("a literal QA Engineer sweep with widening off does not match SDET", async () => {
  const row: CatalogRow = { name: "Example", source: "greenhouse", token: "literalqa", industry: "", country: "" };
  globalThis.fetch = (async () =>
    Response.json({
      jobs: [
        {
          id: 1,
          title: "SDET",
          company_name: "Example",
          absolute_url: "https://job-boards.greenhouse.io/literalqa/jobs/1",
          first_published: now(),
        },
      ],
    })) as typeof fetch;
  const result = await catalogSweep({ roles: ["QA Engineer"], widen_roles: false, exhaustive: true }, [row]);
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    [],
  );
});

test("a Workday plan points its catalog step at Workday rows", () => {
  const plan = runPlanSearch({ roles: ["Engineer"], sources: ["workday"], full_sweep: false });
  assert.deepEqual(plan.catalog?.filter.sources, ["workday"]);
});

test("drop_undated drops undated postings even when age filtering is off", async () => {
  globalThis.fetch = (async () => new Response("<html><title>Engineer</title></html>")) as typeof fetch;
  const result = await verifyJobs({
    urls: [{ url: "https://example.org/jobs/1", title: "Engineer" }],
    freshness_hours: 0,
    drop_undated: true,
  });
  assert.equal(result.jobs.length, 0);
});

test("Greenhouse pay stated at the end of a long description is still found", async () => {
  const filler = "<p>" + "We build things. ".repeat(80) + "</p>";
  globalThis.fetch = (async () =>
    Response.json({
      id: 7,
      title: "QA Engineer",
      company_name: "Acme",
      absolute_url: "https://job-boards.greenhouse.io/acme/jobs/7",
      first_published: now(),
      content: `${filler}<p>The base salary range for this role is $120,000 - $150,000.</p>`,
    })) as typeof fetch;
  const enriched = await enrichGreenhouse("https://job-boards.greenhouse.io/acme/jobs/7");
  assert.match(enriched?.salary ?? "", /120,000/);
});

test("the report keeps undated postings visible under a 24-hour filter", () => {
  const html = renderReport({
    jobs: [
      {
        id: "undated1",
        title: "Engineer",
        company: "Acme",
        location: "Remote",
        remote: true,
        posted_at: null,
        freshness_confidence: "low",
        source: "icims",
        apply_url: "https://example.org/jobs/1",
        snippet: "",
        salary: null,
      },
    ],
    window: "24",
  });
  const row = {
    style: {} as Record<string, string>,
    getAttribute: () => "",
    querySelector: () => ({ addEventListener() {} }),
  };
  const document = {
    getElementById: () => ({ addEventListener() {}, textContent: "", value: "24" }),
    querySelectorAll: (selector: string) => (selector === "li.job" ? [row] : []),
  };
  runInNewContext(
    html.match(/<script>([\s\S]*?)<\/script>/)![1],
    { URLSearchParams, location: { search: "" }, document },
    { timeout: 250 },
  );
  assert.notEqual(row.style.display, "none");
});

test("two jobs passed without ids get separate reviewed keys", () => {
  const base = {
    title: "Engineer",
    company: "Acme",
    location: "Remote",
    remote: true,
    posted_at: new Date().toISOString(),
    freshness_confidence: "high" as const,
    source: "greenhouse",
    snippet: "",
    salary: null,
  };
  const html = renderReport({
    jobs: [
      { ...base, id: "", apply_url: "https://example.org/jobs/1" },
      { ...base, id: "", apply_url: "https://example.org/jobs/2" },
    ],
  });
  const ids = [...html.matchAll(/data-id="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 2, `keys: ${ids.join(", ")}`);
});
