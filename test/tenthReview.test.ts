import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { classifyWorkplace } from "../src/core/location.js";
import { resolveBoards } from "../src/core/resolveBoard.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { buildSearchPlan } from "../src/core/searchPlan.js";
import { getSource } from "../src/core/sources.js";
import { resetSweeps } from "../src/core/sweepJobs.js";
import { isBoardPage, verifyJobs } from "../src/core/verifyJobs.js";
import { extractSalary } from "../src/enrich/salary.js";
import { createServer } from "../src/mcp/server.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user review of 0.4.19's code: hybrid and onsite Workday jobs passing a remote filter, benefits read as pay, board pages returned as jobs, remote Zoho jobs marked onsite, a miscounted undated warning, blank roles, Personio's .de boards, discovery starved for a third role, and a slow lookup of an unknown company. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  resetBoardCache();
  globalThis.fetch = realFetch;
});

// --- Workday's "Partially Remote" and "Not Remote" ---

test("Workday's Partially Remote is hybrid and Not Remote is onsite, stated or in the text", () => {
  assert.equal(classifyWorkplace("Partially Remote"), "hybrid");
  assert.equal(classifyWorkplace("Not Remote"), "onsite");
  assert.equal(classifyWorkplace("Fully Remote"), "remote");
  assert.equal(classifyWorkplace(null, "Brooklyn, NY · Partially Remote"), "hybrid");
  assert.equal(classifyWorkplace(null, "Non-remote, Austin"), "onsite");
  assert.equal(classifyWorkplace(null, "Remote - US"), "remote");
});

test("a remote-only board read leaves out Workday jobs that are partially or not remote", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const postings = [
    ["Product Manager A", "/job/Brooklyn/Product-Manager-A_JR1", "Partially Remote"],
    ["Product Manager B", "/job/Brooklyn/Product-Manager-B_JR2", "Not Remote"],
    ["Product Manager C", "/job/Remote/Product-Manager-C_JR3", "Fully Remote"],
  ] as const;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.endsWith("/jobs")) {
      return Response.json({
        total: postings.length,
        jobPostings: postings.map(([title, externalPath]) => ({ title, externalPath, postedOn: "Posted Today" })),
      });
    }
    const posting = postings.find(([, path]) => url.endsWith(path))!;
    return Response.json({ jobPostingInfo: { title: posting[0], startDate: today, remoteType: posting[2] } });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "etsy.wd5/Etsy_Careers" }],
    roles: ["Product Manager"],
    remote: true,
    freshness_hours: 48,
  });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.workplace]),
    [["Product Manager C", "remote"]],
  );
});

// --- a benefit is not pay ---

test("a monthly company contribution is a benefit, not a salary", () => {
  assert.equal(extractSalary("We contribute $100/month toward your phone."), "");
  assert.equal(
    extractSalary("Life assurance 4 x annual salary Flexible Benefits Platform with £25/month Company contribution"),
    "",
  );
  assert.equal(extractSalary("Salary and benefits: $120,000 - $140,000 per year"), "$120,000 - $140,000 per year");
  assert.equal(extractSalary("$500/month toward internet. Base pay $130,000 - $150,000"), "$130,000 - $150,000");
  assert.equal(extractSalary("Pension contributions 4.5% matched. Salary £60,000 - £70,000"), "£60,000 - £70,000");
});

// --- a board is not a posting ---

const boards = [
  "https://job-boards.greenhouse.io/syllo",
  "https://apply.workable.com/azumo/",
  "https://apply.workable.com/ipullrank/?not_found=true",
  "https://jobs.lever.co/aledade?lever-via=y0IuyjO7jk&workplaceType=remote",
  "https://raftlabs.zohorecruit.in/jobs/Careers",
  "https://etsy.wd5.myworkdayjobs.com/en-US/Etsy_Careers",
];
const postingLinks = [
  "https://job-boards.greenhouse.io/syllo/jobs/4533137009",
  "https://apply.workable.com/azumo/j/ABC123DEF/",
  "https://jobs.lever.co/aledade/797e906f-de6b-4f7b-b9f1-c1a5b26f6397",
  "https://rayda.zohorecruit.com/jobs/Careers/759575000003651037/Software-Support-Engineer",
  "https://relpro.zohorecruit.com/recruit/ViewJob.na?digest=H0K&embedsource=CareerSite",
  "https://etsy.wd5.myworkdayjobs.com/en-US/Etsy_Careers/job/Brooklyn-New-York/Senior-Product-Manager_JR6155-1",
  "https://careers.toasttab.com/jobs?gh_jid=8439956",
];

test("a board's front page is told apart from a posting on it", () => {
  for (const url of boards) assert.equal(isBoardPage(url), true, url);
  for (const url of postingLinks) assert.equal(isBoardPage(url), false, url);
});

test("verify_jobs rejects board pages without fetching them, and says to expand them", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(urlOf(input));
    return new Response("<title>Syllo</title>");
  }) as typeof fetch;
  const result = await verifyJobs({ urls: boards, freshness_hours: 168 });
  assert.deepEqual(result.jobs, []);
  assert.deepEqual(asked, []);
  assert.equal(result.rejected.length, boards.length);
  assert.ok(result.rejected.every((r) => /job board, not a posting.*expand_boards/.test(r.reason)));
  assert.ok(result.warnings.some((w) => /company job boards rather than postings/.test(w)));
  assert.ok(!result.warnings.some((w) => /outbound safety checks/.test(w)));
});

// --- Zoho's Remote_Job ---

test("verify_jobs reads Zoho's Remote_Job flag, as the board read does", async () => {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "\\-");
  const record =
    String.raw`\x22Posting_Title\x22:\x22Software Engineer\x22,\x22Remote_Job\x22:true,\x22Date_Opened\x22:\x22` +
    today +
    String.raw`\x22`;
  globalThis.fetch = (async () =>
    new Response(`<meta property="og:title" content="Crate - Software Engineer">${record}`)) as typeof fetch;
  const result = await verifyJobs({
    urls: ["https://getcrate.zohorecruit.com/jobs/Careers/812772000000547737/Software-Engineer"],
    freshness_hours: 48,
  });
  assert.deepEqual(
    result.jobs.map((j) => [j.title, j.remote, j.workplace]),
    [["Software Engineer", true, "remote"]],
    JSON.stringify(result.rejected),
  );
});

// --- the undated warning counts what is returned ---

test("the undated warning counts the undated postings actually returned", async () => {
  const live = "https://acme.example/careers/qa-1";
  const dead = "https://acme.example/careers/qa-2";
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input) === dead ? new Response("", { status: 404 }) : new Response("<h1>QA Engineer</h1>")) as typeof fetch;
  const result = await verifyJobs({
    urls: [
      { url: live, title: "QA Engineer" },
      { url: dead, title: "QA Engineer" },
    ],
    freshness_hours: 168,
  });
  const undated = result.jobs.filter((j) => !j.posted_at).length;
  const warning = result.warnings.find((w) => /carry no trustworthy timestamp/.test(w)) ?? "";
  assert.match(warning, new RegExp(`^${undated} returned posting`));
});

// --- blank roles are an error ---

test("plan_search and find_jobs refuse roles that are all blank", async () => {
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    for (const name of ["plan_search", "find_jobs"]) {
      const result = (await client.callTool({ name, arguments: { roles: ["  "] } })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      assert.equal(result.isError, true, name);
      assert.match(result.content[0]!.text, /every role was blank/, name);
    }
  } finally {
    resetSweeps();
    await Promise.all([client.close(), server.close()]);
  }
});

// --- Personio's two domains ---

test("Personio searches cover jobs.personio.de as well as .com", () => {
  const personio = getSource("personio")!;
  assert.match(personio.siteClause, /site:jobs\.personio\.de/);
  assert.match(personio.siteClause, /site:jobs\.personio\.com/);
  assert.ok(personio.domains.includes("personio.de"));
});

// --- every role gets board discovery ---

test("board discovery gives every role a share under the cap", () => {
  const plan = buildSearchPlan({ roles: ["Software Engineer", "Product Manager", "Marketing Analyst"], remote: true });
  const terms = new Set(plan.board_discovery.map((s) => s.query.split(" ")[0]));
  assert.deepEqual([...terms].sort(), ["analyst", "product", "software"]);
});

// --- an unknown company is looked up quickly ---

test("a platform that throttles a lookup is not asked again for the same name", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    if (url.includes("apply.workable.com")) return new Response("", { status: 429 });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const result = await resolveBoards(["Zyqvorth Labs Intl"], ["greenhouse", "workable"]);
  assert.deepEqual(result.unresolved, ["Zyqvorth Labs Intl"]);
  assert.equal(asked.filter((url) => url.includes("apply.workable.com")).length, 1, asked.join("\n"));
  assert.ok(asked.filter((url) => url.includes("greenhouse")).length > 1);
});
