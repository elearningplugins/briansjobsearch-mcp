import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { parseArgs } from "../src/cli/args.js";
import { expandInputFromFlags } from "../src/cli/inputs.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards, localStamp } from "../src/core/expandBoards.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { enrich } from "../src/enrich/index.js";
import { extractSalary } from "../src/enrich/salary.js";
import { ageInHours, placeInWindow } from "../src/core/freshness.js";
import { relativeAge } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user review of 0.4.22 mid-sweep: an hourly range lost to a "Perks:" heading, Jobvite's share sentence used as the title, and perks spent on something or paid for referrals read as pay. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
const realZone = process.env.TZ;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.TZ = realZone;
  resetBoardCache();
});

test("a benefit word that heads the next section does not make the figure before it a benefit", () => {
  assert.equal(extractSalary("Compensation: $30-50/hour Perks: free lunch"), "$30-50/hour");
  assert.equal(extractSalary("$60/hour Benefits: health"), "$60/hour");
  assert.equal(extractSalary("Perks: €60/month Lifestyle allowance"), "");
});

test("a figure spent on something, or paid for a referral, is a perk", () => {
  assert.equal(extractSalary("$75 per month for wellness"), "");
  assert.equal(extractSalary("We offer $75 per month for your phone"), "");
  assert.equal(extractSalary("$500 - $1,000 referral bonus"), "");
  assert.equal(extractSalary("$100,000 - $120,000 for this role"), "$100,000 - $120,000");
  assert.equal(extractSalary("$25/hour for the first 90 days"), "$25/hour");
  assert.equal(extractSalary("Base pay range $84,640 - $105,800 Target Bonus Percentage 12.5%"), "$84,640 - $105,800");
});

test("Jobvite's 'is looking for' share title gives the role as the title and the employer as the company", async () => {
  globalThis.fetch = (async () =>
    new Response(
      '<title>Ziff Davis Careers - Senior Software Engineer (Remote)</title><meta property="og:site_name" content="Ziff Davis Careers"><meta property="og:title" content="TDS Gift Cards is looking for Senior Software Engineer (Remote).">',
    )) as typeof fetch;
  const job = await enrich({
    url: "https://jobs.jobvite.com/ziffdavis/job/oGkaBfwv",
    title: "",
    snippet: "",
  } as Parameters<typeof enrich>[0]);
  assert.equal(job.title, "Senior Software Engineer (Remote)");
  assert.equal(job.company, "TDS Gift Cards");
});

test("a Workday 'Posted Today' read on a US evening is dated that evening's day, not tomorrow in UTC", async (t) => {
  process.env.TZ = "America/Chicago";
  // 02:30 UTC on the 22nd is 20:30 on the 21st in Chicago.
  const evening = Date.parse("2026-12-22T02:30:00Z");
  assert.equal(localStamp(evening), "2026-12-21T20:30:00.000-06:00");
  assert.equal(Date.parse(localStamp(evening)), evening);
  t.mock.timers.enable({ apis: ["Date"], now: evening });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    // The posting's own page refuses, so only the list's relative age dates it.
    if (url.includes("/job/")) return new Response("", { status: 403 });
    return Response.json({
      total: 2,
      jobPostings: [
        {
          title: "QA Engineer",
          externalPath: "/job/Remote/QA-Engineer_R1",
          locationsText: "Remote",
          postedOn: "Posted Today",
        },
        {
          title: "QA Lead",
          externalPath: "/job/Remote/QA-Lead_R2",
          locationsText: "Remote",
          postedOn: "Posted Yesterday",
        },
      ],
    });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "workday", token: "acme.wd5/acme_careers" }],
    freshness_hours: 24,
  });
  assert.deepEqual(
    result.jobs.map((job) => [job.title, job.posted_at, job.freshness_confidence]),
    [
      ["QA Engineer", "2026-12-21", "low"],
      ["QA Lead", "2026-12-20", "low"],
    ],
  );
});

test("the report gives an estimated date in days, never minutes", () => {
  const now = Date.now();
  const read = new Date(now - 5 * 60_000).toISOString();
  assert.equal(relativeAge(read, now, true), "today");
  assert.equal(relativeAge(read, now), "5m ago");
});

test("a bare day is still today on the reader's own calendar, and no zone loses a job the UTC reading kept", () => {
  // 03:00 UTC on the 23rd: still the evening of the 22nd in Chicago, already midday in Tokyo.
  const now = Date.parse("2026-12-23T03:00:00Z");
  process.env.TZ = "America/Chicago";
  assert.equal(ageInHours("2026-12-22", now), 24);
  assert.equal(placeInWindow("2026-12-22", 24, now), "inside");
  assert.equal(relativeAge("2026-12-22", now), "today");
  assert.equal(placeInWindow("2026-12-21", 24, now), "outside");
  process.env.TZ = "Asia/Tokyo";
  assert.equal(ageInHours("2026-12-22", now), 27);
  assert.equal(placeInWindow("2026-12-23", 24, now), "inside");
  process.env.TZ = "UTC";
  assert.equal(ageInHours("2026-12-22", now), 27);
});

test("expand_boards with a location leaves out postings stated to be in another country, and says so", async () => {
  const hour = new Date(Date.now() - 3_600_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("ashbyhq")) {
      const job = (id: string, location: string) => ({
        id,
        title: "QA Engineer",
        location,
        publishedAt: hour,
        jobUrl: `https://jobs.ashbyhq.com/acme/${id}`,
      });
      return Response.json({
        jobs: [
          job("austin", "Austin, TX"),
          job("remote", "Remote"),
          job("toronto", "Toronto, Canada"),
          job("ca-remote", "Remote - Canada"),
        ],
      });
    }
    // Workday's list names no country; the posting's own page names Canada.
    if (url.includes("/job/"))
      return Response.json({
        jobPostingInfo: {
          title: "QA Engineer",
          startDate: new Date().toISOString().slice(0, 10),
          location: "Remote",
          remoteType: "Remote",
          jobRequisitionLocation: { country: { alpha2Code: "CA" } },
        },
      });
    return Response.json({
      total: 1,
      jobPostings: [
        { title: "QA Engineer", externalPath: "/job/Remote/QA_R9", locationsText: "Remote", postedOn: "Posted Today" },
      ],
    });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [
      { source: "ashby", token: "acme" },
      { source: "workday", token: "acme.wd5/careers" },
    ],
    location: "United States",
    freshness_hours: 48,
    limit: 0,
  });
  assert.deepEqual(result.jobs.map((job) => job.apply_url.split("/").pop()).sort(), ["austin", "remote"]);
  assert.ok(
    result.warnings.some((warning) =>
      /Left out 3 posting\(s\) stated to be in another country than "United States"/.test(warning),
    ),
    result.warnings.join("\n"),
  );
  assert.equal(
    expandInputFromFlags(parseArgs(["--companies", "A", "--location", "Canada"]).flags, []).location,
    "Canada",
  );
});
