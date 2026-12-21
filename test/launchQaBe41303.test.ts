import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { companyFromHost } from "../src/enrich/page.js";
import { resetRateLimits } from "../src/mcp/rateLimit.js";
import { createServer } from "../src/mcp/server.js";
import { renderReport } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the be41303 launch QA run: source validation, ADP dates and verification, catalog names, Workday estimates, report layout and wording. */

const realFetch = globalThis.fetch;
const realTz = process.env.TZ;
let client: Client;
let server: ReturnType<typeof createServer>;

before(async () => {
  server = createServer();
  client = new Client({ name: "launch-qa", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  await client.listTools();
});
after(async () => {
  await Promise.all([server.close(), client.close()]);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realTz === undefined) delete process.env.TZ;
  else process.env.TZ = realTz;
  resetBoardCache();
  resetRateLimits();
});

const raw = (name: string, args: object) => client.callTool({ name, arguments: args as Record<string, unknown> });
const message = (result: Awaited<ReturnType<typeof raw>>) => JSON.stringify(result.content);

// --- a source restriction is never silently dropped ---

for (const [name, args, wanted] of [
  ["a misspelled field", { roles: ["Product Manager"], soruces: ["ashby"] }, /soruces/],
  ["an empty sources list", { roles: ["Product Manager"], sources: [] }, /empty/],
  ["a blank source", { roles: ["Product Manager"], sources: ["  "] }, /empty/],
  ["an unknown source", { roles: ["Product Manager"], sources: ["asheby"] }, /asheby/],
  ["an unknown source beside a known one", { roles: ["Product Manager"], sources: ["ashby", "asheby"] }, /asheby/],
] as const) {
  test(`plan_search refuses ${name} instead of searching every platform`, async () => {
    const result = await raw("plan_search", { ...args, full_sweep: false });
    assert.equal(result.isError, true);
    assert.match(message(result), wanted);
  });
}

test("find_jobs refuses a field it does not support", async () => {
  const result = await raw("find_jobs", { roles: ["Product Manager"], widen_roles: false });
  assert.equal(result.isError, true);
  assert.match(message(result), /widen_roles/);
});

test("a valid source list, in any case, still plans one platform", async () => {
  const result = await raw("plan_search", { roles: ["Product Manager"], sources: [" Ashby "], full_sweep: false });
  assert.ok(!result.isError, message(result));
  const plan = result.structuredContent as { searches: Array<{ source: string }> };
  assert.deepEqual([...new Set(plan.searches.map((s) => s.source))], ["ashby"]);
});

test("catalog_boards refuses an unknown platform", async () => {
  const result = await raw("catalog_boards", { sources: ["asheby"], limit: 5 });
  assert.equal(result.isError, true);
});

// --- ADP: one date whatever the computer's timezone, and verification from the record ---

const CID = "340bcf7f-6e2a-408c-8463-00c0e70177ce";
const ITEM = "9201484318719_2";
const ADP_LINK = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&jobId=${ITEM}`;
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const requisition = {
  itemID: ITEM,
  requisitionTitle: "Software Engineer III, OneSAF",
  postDate: `${yesterday}T06:49:00`,
  requisitionDescription: "<p>ECS is seeking a motivated engineer.</p>",
  requisitionLocations: [{ nameCode: { shortName: "Orlando, FL, US" } }],
};

function serveAdp(detail: number | object = requisition): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job-requisitions?")) return Response.json({ jobRequisitions: [requisition] });
    if (url.includes(`/job-requisitions/${ITEM}`)) {
      return typeof detail === "number" ? new Response("", { status: detail }) : Response.json(detail);
    }
    // The posting page itself is a script shell that shows nothing.
    return new Response('<html><body><div id="app"></div><script src="app.js"></script></body></html>', {
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
}

test("an ADP posting gets the same day in every timezone, at medium confidence", async () => {
  const read = async (tz: string) => {
    process.env.TZ = tz;
    resetBoardCache();
    serveAdp();
    const { jobs } = await expandBoards({ boards: [{ source: "adp", token: CID }], freshness_hours: 168, limit: 0 });
    return jobs.map((j) => [j.posted_at, j.freshness_confidence]);
  };
  const utc = await read("UTC");
  assert.deepEqual(utc, [[yesterday, "medium"]]);
  assert.deepEqual(await read("America/Chicago"), utc);
  assert.deepEqual(await read("Asia/Tokyo"), utc);
});

test("verify_jobs reads an ADP posting from its record and confirms the link", async () => {
  serveAdp();
  const result = await verifyJobs({ urls: [ADP_LINK], freshness_hours: 168, require_live: true, drop_undated: true });
  assert.deepEqual(result.rejected, []);
  const [job] = result.jobs;
  assert.equal(job?.title, "Software Engineer III, OneSAF");
  assert.equal(job?.location, "Orlando, FL, US");
  assert.equal(job?.posted_at, yesterday);
  assert.equal(job?.freshness_confidence, "medium");
  assert.equal(job?.link_status, "confirmed");
  // ADP's host is every employer's, so it names none rather than "workforcenow".
  // The record names no employer, so the catalog's name for the board stands in.
  assert.equal(job?.company, "Engineering & Computer Simulations");
});

test("an ADP requisition its API no longer has is rejected as gone", async () => {
  serveAdp(404);
  const result = await verifyJobs({ urls: [ADP_LINK], freshness_hours: 168 });
  assert.equal(result.jobs.length, 0);
  assert.match(result.rejected[0]!.reason, /ADP no longer has this requisition/);
});

test("a shared platform host gives no employer name", () => {
  assert.equal(companyFromHost(ADP_LINK), "");
  assert.equal(companyFromHost("https://myjobs.adp.com/acme/cx/job-details?reqId=1"), "");
  assert.equal(companyFromHost("https://acme.workable.com/j/ABC"), "acme");
});

// --- catalog names stand in for missing or guessed ones ---

test("a catalog board's recorded name replaces a feed that names no employer", async () => {
  serveAdp();
  const { jobs } = await expandBoards({
    boards: [{ source: "adp", token: CID, name: "ECS Federal" }],
    freshness_hours: 168,
  });
  assert.equal(jobs[0]?.company, "ECS Federal");
});

test("a name the feed states is kept over the catalog's", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      jobs: [
        {
          id: "1",
          title: "QA Engineer",
          absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
          updated_at: new Date().toISOString(),
          first_published: new Date().toISOString(),
          location: { name: "Remote" },
          company_name: "Acme Robotics",
        },
      ],
    })) as typeof fetch;
  const { jobs } = await expandBoards({
    boards: [{ source: "greenhouse", token: "acme", name: "Acme Holdings" }],
  });
  assert.notEqual(jobs[0]?.company, "Acme Holdings");
});

// --- Workday: a list's relative date without its detail page is an estimate ---

test("a Workday posting whose detail page could not be read is marked low confidence, with a warning", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job/")) return new Response("", { status: 503 });
    return Response.json({
      total: 1,
      jobPostings: [
        {
          title: "QA Engineer",
          externalPath: "/job/Chicago/QA_JR1",
          locationsText: "Chicago",
          postedOn: "Posted Today",
        },
      ],
    });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "acme.wd5/Careers" }],
    roles: ["QA Engineer"],
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]!.freshness_confidence, "low");
  assert.ok(result.warnings.some((w) => /relative date/.test(w)));
});

// --- pages: entities, blank location parts, filtered-out advice ---

const page = (posting: object) =>
  `<html><body><h1>QA Engineer</h1><button>Apply</button><script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "QA Engineer",
    datePosted: new Date(Date.now() - 3_600_000).toISOString(),
    hiringOrganization: { name: "Acme" },
    ...posting,
  })}</script></body></html>`;
const servePage = (html: string) => {
  globalThis.fetch = (async () => new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;
};

test("an escaped apostrophe in a posting's description reads as an apostrophe", async () => {
  servePage(page({ description: "<p>We&#38;#39;ve got a team you&amp;#39;ll like.</p>" }));
  const { jobs } = await verifyJobs({ urls: ["https://example.org/jobs/qa-engineer"] });
  assert.match(jobs[0]!.snippet, /We've got a team you'll like\./);
});

test("a blank part of a posting's address leaves no stray comma", async () => {
  servePage(
    page({
      jobLocation: { address: { addressLocality: "Chicago", addressRegion: " ", addressCountry: "US" } },
    }),
  );
  const { jobs } = await verifyJobs({ urls: ["https://example.org/jobs/qa-engineer"] });
  assert.equal(jobs[0]!.location, "Chicago, US");
});

test("expand_career_page says postings were read but filtered out, rather than that none were stated", async () => {
  servePage(page({ url: "https://example.org/jobs/1" }));
  const result = await raw("expand_career_page", { urls: ["https://example.org/jobs/"], roles: ["Accountant"] });
  const { jobs, next_step } = result.structuredContent as { jobs: unknown[]; next_step: string };
  assert.equal(jobs.length, 0);
  assert.match(next_step, /Read 1 posting\(s\), but none matched/);
});

test("catalog_boards names allow_unfiltered when it holds back the rest of a large slice", async () => {
  const result = await raw("catalog_boards", { sources: ["ashby"], limit: 5 });
  const page = result.structuredContent as { next_offset: number | null; total: number; next_step: string };
  assert.equal(page.next_offset, null);
  assert.ok(page.total > 1000);
  assert.match(page.next_step, /allow_unfiltered/);
  assert.doesNotMatch(page.next_step, /last page/);
});

// --- the report fits a phone ---

test("report cards let long names, titles and pay wrap", () => {
  const html = renderReport({
    jobs: [
      {
        id: "1",
        title: "Engineer",
        company: "Childhealthandwellbeingservicesincorporatedlimitedliabilitycompany",
        location: "Remote",
        remote: true,
        posted_at: new Date().toISOString(),
        freshness_confidence: "high",
        source: "greenhouse",
        apply_url: "https://job-boards.greenhouse.io/acme/jobs/1",
        snippet: "",
        salary: "$135,000 - $170,000 per year plus equity and benefits",
      },
    ],
    now: Date.now(),
  });
  assert.match(html, /\.meta \{[^}]*overflow-wrap: anywhere/);
  assert.match(html, /\.salary \{ white-space: normal; overflow-wrap: anywhere/);
  assert.match(html, /\.job-side \{[^}]*flex-wrap: wrap/);
});
