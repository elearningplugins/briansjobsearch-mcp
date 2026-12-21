import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { titleMatches } from "../src/core/expandBoards.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { urlOf } from "./helpers/urlOf.js";

/** Problems an end-user run of 0.4.18 found: verify_jobs read less than expand_boards did for the same posting (Ashby and Lever pay, an Ashby board with a space, a Greenhouse range written with &mdash;), could not read employer pages carrying gh_jid or any Workday posting, and "Business Manager, Product Pricing" matched Product Manager. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
});

const recent = () => new Date(Date.now() - 3_600_000).toISOString();
const page = (title: string) =>
  new Response(`<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`);

test("verify_jobs reads an Ashby posting's pay, and a board name with a space, as the board read does", async () => {
  const id = "5019267a-84cf-4cea-9878-1057ec2b3a71";
  const url = `https://jobs.ashbyhq.com/PAR%20Technology/${id}`;
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const at = urlOf(input);
    asked.push(at);
    if (at.startsWith("https://api.ashbyhq.com/posting-api/job-board/PAR%20Technology?includeCompensation=true")) {
      return Response.json({
        jobs: [
          {
            id,
            title: "Software Engineer",
            location: "Remote United States",
            publishedAt: recent(),
            jobUrl: url,
            compensation: { scrapeableCompensationSalarySummary: "$110K - $130K" },
          },
        ],
      });
    }
    if (at.includes("api.ashbyhq.com")) return new Response("", { status: 404 });
    return page("Software Engineer");
  }) as typeof fetch;
  const result = await verifyJobs({ urls: [url], freshness_hours: 168 });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.location, j.freshness_confidence, j.salary]),
    [["Software Engineer", "Remote United States", "high", "$110K - $130K"]],
    JSON.stringify({ asked, rejected: result.rejected }),
  );
});

for (const [name, posting, pay] of [
  ["salaryRange", { salaryRange: { min: 153000, max: 207000, currency: "USD" } }, "$153,000 - $207,000"],
  [
    "a Compensation section in lists",
    { lists: [{ text: "Compensation", content: "<li>The range for this role is $150,000 - $170,000 per year.</li>" }] },
    "$150,000 - $170,000 per year",
  ],
] as const) {
  test(`verify_jobs reads a Lever posting's pay from ${name}, as the board read does`, async () => {
    const url = "https://jobs.lever.co/aledade/797e906f-de6b-4f7b-b9f1-c1a5b26f6397";
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      urlOf(input).includes("api.lever.co")
        ? Response.json({ text: "Data Engineer", createdAt: Date.now() - 3_600_000, hostedUrl: url, ...posting })
        : page("Data Engineer")) as typeof fetch;
    const result = await verifyJobs({ urls: [url], freshness_hours: 168 });
    assert.deepEqual(
      result.jobs.map((j) => j.salary),
      [pay],
    );
  });
}

test("verify_jobs keeps both ends of a Greenhouse range written with an escaped dash", async () => {
  const url = "https://job-boards.greenhouse.io/tailscale/jobs/4765278005";
  const content =
    "&lt;p&gt;About the role&lt;/p&gt;&lt;div class=&quot;pay-range&quot;&gt;&lt;span&gt;$192,000&lt;/span&gt;&lt;span class=&quot;divider&quot;&gt;&amp;mdash;&lt;/span&gt;&lt;span&gt;$240,000 USD&lt;/span&gt;&lt;/div&gt;";
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).includes("boards-api.greenhouse.io")
      ? Response.json({ title: "Group Product Manager", company_name: "Tailscale", first_published: recent(), content })
      : page("Group Product Manager")) as typeof fetch;
  const result = await verifyJobs({ urls: [url], freshness_hours: 168 });
  assert.deepEqual(
    result.jobs.map((j) => j.salary),
    ["$192,000 — $240,000 USD"],
  );
});

test("verify_jobs reads an employer page carrying gh_jid from its Greenhouse board, found through the embed link", async () => {
  const url = "https://www.samsara.com/company/careers/roles/8439071?gh_jid=8439071";
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const at = urlOf(input);
    asked.push(at);
    if (at === "https://boards.greenhouse.io/embed/job_app?token=8439071") {
      return new Response(null, {
        status: 301,
        headers: { location: "https://job-boards.greenhouse.io/embed/job_app?for=samsara&token=8439071" },
      });
    }
    if (at.startsWith("https://job-boards.greenhouse.io/embed/job_app")) return new Response("<html></html>");
    if (at === "https://boards-api.greenhouse.io/v1/boards/samsara/jobs/8439071") {
      return Response.json({
        title: "Applied Product Manager, AI Agents ",
        company_name: "Samsara",
        location: { name: "Remote - DC; Remote - NYC; Remote - SF Bay Area" },
        first_published: recent(),
        absolute_url: url,
        content: "",
      });
    }
    // The employer's page titles itself "<job> - <locations>", which once read as "<company> - <job>".
    return page("Applied Product Manager, AI Agents - Remote - DC; Remote - NYC; Remote - SF Bay Area");
  }) as typeof fetch;
  const result = await verifyJobs({ urls: [url], freshness_hours: 168 });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.company, j.location, j.freshness_confidence]),
    [["Applied Product Manager, AI Agents", "Samsara", "Remote - DC; Remote - NYC; Remote - SF Bay Area", "high"]],
    JSON.stringify({ asked, rejected: result.rejected }),
  );
});

const workdayUrl =
  "https://fifththird.wd5.myworkdayjobs.com/en-US/53careers/job/Virtual/Mortgage-Optimization-Manager_R76331";
const workdayDetail =
  "https://fifththird.wd5.myworkdayjobs.com/wday/cxs/fifththird/53careers/job/Virtual/Mortgage-Optimization-Manager_R76331";

test("verify_jobs reads a Workday posting from the JSON its page loads, not the page", async () => {
  const today = new Date().toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input) === workdayDetail
      ? Response.json({
          jobPostingInfo: {
            title: "Mortgage Optimization Manager",
            location: "Virtual",
            startDate: today,
            canApply: true,
            posted: true,
            jobRequisitionLocation: { country: { alpha2Code: "US" } },
            jobDescription: "<p>Pay range: $96,500 - $207,500 per year.</p>",
          },
          hiringOrganization: { name: "Fifth Third Bank" },
        })
      : // The page itself answers a client without cookies with throttling, as Workday did live.
        new Response("", { status: 429 })) as typeof fetch;
  const result = await verifyJobs({ urls: [workdayUrl], freshness_hours: 168 });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.company, j.posted_at, j.freshness_confidence, j.salary]),
    [["Mortgage Optimization Manager", "Fifth Third Bank", today, "medium", "$96,500 - $207,500 per year"]],
    JSON.stringify(result.rejected),
  );
});

test("verify_jobs reports a Workday posting whose detail is gone as closed", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input) === workdayDetail
      ? new Response("", { status: 404 })
      : new Response("", { status: 429 })) as typeof fetch;
  const result = await verifyJobs({ urls: [workdayUrl], freshness_hours: 168 });
  assert.deepEqual(result.jobs, []);
  assert.match(JSON.stringify(result.rejected), /closed|no longer|gone/i);
});

test("a manager of another function is not a Product Manager", () => {
  for (const title of ["Business Manager, Product Pricing", "Product Pricing Manager", "Product Operations Manager"]) {
    assert.equal(titleMatches(title, ["Product Manager"]), false, title);
  }
  for (const title of ["Senior Product Manager, Business Applications", "Product Manager, Pricing"]) {
    assert.equal(titleMatches(title, ["Product Manager"]), true, title);
  }
  assert.equal(titleMatches("Revenue Operations Manager", ["Operations Manager"]), true);
});
