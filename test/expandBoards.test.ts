import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { list, rec } from "../src/core/json.js";
import { urlOf } from "./helpers/urlOf.js";

import { withDeadline } from "../src/core/deadline.js";

import {
  expandBoards,
  boardFromUrl,
  zohoHost,
  titleMatches,
  bambooLocation,
  applicantProDomainId,
  applicantProPay,
  parseTrakstarFeed,
  pinpointPay,
  parseTeamtailorFeed,
  recruiteePay,
  collapseWorkableJobs,
  jobDivaLocation,
  jobDivaRemote,
  jobDivaPay,
  dayforcePay,
  dayforcePostedAt,
  decodeEntities,
  embeddedBoardCompanies,
  plainText,
  mentionsAny,
  workableSearchCompany,
  paylocityEmployer,
  type BoardSource,
} from "../src/core/expandBoards.js";
import { boardCacheStats, resetBoardCache, rememberPostings } from "../src/core/boardCache.js";
import { parseZohoCompanyName, parseZohoDateOpened, parseZohoJobsList } from "../src/core/zoho.js";
import { extractSalary } from "../src/enrich/salary.js";
import { isExcludedBoard, excludedBoardReason } from "../src/core/sources.js";
import { EMBRACE_DATE_OPENED, stubEmbraceZoho } from "./helpers/zohoEmbraceStub.js";
import { readLearned, recordLearnedBoards } from "../src/core/learnedBoards.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** Serves one Greenhouse board; records which URLs were requested. */
function stubGreenhouse(jobs: Array<{ title: string; hours: number }>) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    seen.push(url);
    return {
      status: 200,
      ok: true,
      url,
      json: async () => ({
        jobs: jobs.map((j, i) => ({
          title: j.title,
          company_name: "Acme",
          absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${i}`,
          location: { name: "Remote" },
          first_published: hoursAgo(j.hours),
        })),
      }),
      text: async () => "",
    } as Response;
  }) as typeof fetch;
  return seen;
}

test("SmartRecruiters and Breezy board tokens are recognised", () => {
  assert.deepEqual(boardFromUrl("https://jobs.smartrecruiters.com/ADCEnergy/743999848103226"), {
    source: "smartrecruiters",
    token: "ADCEnergy",
  });
  // Breezy identifies the company by subdomain rather than path.
  assert.deepEqual(boardFromUrl("https://adbro.breezy.hr/p/abc123-role"), { source: "breezy", token: "adbro" });
});

test("board tokens are read from posting URLs of each supported ATS", () => {
  assert.deepEqual(boardFromUrl("https://job-boards.greenhouse.io/gympass/jobs/8733968002"), {
    source: "greenhouse",
    token: "gympass",
  });
  assert.deepEqual(boardFromUrl("https://boards.greenhouse.io/acme/jobs/1"), { source: "greenhouse", token: "acme" });
  assert.deepEqual(boardFromUrl("https://jobs.lever.co/sprucesystems/abc-def"), {
    source: "lever",
    token: "sprucesystems",
  });
  assert.deepEqual(boardFromUrl("https://jobs.ashbyhq.com/harvey/8d09-2528"), { source: "ashby", token: "harvey" });
  assert.deepEqual(boardFromUrl("https://jobs.dayforcehcm.com/en-US/acams/CANDIDATEPORTAL/jobs/1801"), {
    source: "dayforce",
    token: "acams",
  });
  assert.deepEqual(boardFromUrl("https://jobs.dayforcehcm.com/acams/CANDIDATEPORTAL"), {
    source: "dayforce",
    token: "acams",
  });
});

test("Dayforce expands its anonymous feed with dates, pay and virtual location", async () => {
  const seen: string[] = [];
  const postedDay = new Date(Date.now() - 3_600_000).toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    seen.push(url);
    return new Response(
      JSON.stringify([
        {
          Title: "QA Engineer",
          Description: "Build reliable tests",
          CompanyName: "ACAMS",
          ApplyUrl: "https://jobs.dayforcehcm.com/en-US/acams/CANDIDATEPORTAL/jobs/1/apply",
          City: "Chicago",
          State: "IL",
          Country: "US",
          DatePosted: `${postedDay}T06:00:00`,
          MinHiringRate: 95000,
          MaxHiringRate: 110000,
          IsVirtualLocation: true,
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  // Calendar-day timestamps from an hour ago can be over 24h old just after UTC midnight.
  const result = await expandBoards({ boards: [{ source: "dayforce", token: "acams" }], freshness_hours: 48 });
  assert.deepEqual(seen, ["https://www.dayforcehcm.com/api/acams/V1/JobFeeds"]);
  assert.equal(result.jobs[0].posted_at, postedDay);
  assert.equal(result.jobs[0].freshness_confidence, "medium");
  assert.equal(result.jobs[0].remote, true);
  assert.equal(result.jobs[0].salary, "95,000 – 110,000");
});

test("Dayforce rejects malformed feeds and unsafe tenant tokens", async () => {
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
  const malformed = await expandBoards({ boards: [{ source: "dayforce", token: "acams" }] });
  assert.equal(malformed.meta.boards[0]?.reachable, false);
  const unsafe = await expandBoards({ boards: [{ source: "dayforce", token: "../acams" }] });
  assert.equal(unsafe.meta.boards[0]?.reachable, false);
});

test("Dayforce pay retains numeric rates without inventing a currency", () => {
  assert.equal(dayforcePay({ MinHiringRate: 25, MaxHiringRate: 30 }), "25 – 30");
  assert.equal(dayforcePay({ HiringRate: 27.5 }), "27.5");
  assert.equal(dayforcePay({}), null);
});

test("Dayforce posting dates retain the calendar day without guessing a timezone", () => {
  assert.equal(dayforcePostedAt("2026-08-03T06:00:00"), "2026-08-03T00:00:00.000Z");
  assert.equal(dayforcePostedAt("2024-02-29T23:59:59"), "2024-02-29T00:00:00.000Z");
  assert.equal(dayforcePostedAt("2026-02-29T06:00:00"), null);
  assert.equal(dayforcePostedAt("not-a-date"), null);
});

test("an encoded board name is decoded", () => {
  assert.deepEqual(boardFromUrl("https://jobs.ashbyhq.com/The%20Zebra/abc"), { source: "ashby", token: "The Zebra" });
});

test("URLs from ATS platforms without a board API are ignored", () => {
  // Paylocity, iCIMS and the rest have no public board listing to expand.
  assert.equal(boardFromUrl("https://recruiting.paylocity.com/Recruiting/jobs/Apply/123"), null);
  assert.equal(boardFromUrl("https://careers.icims.com/jobs/123/x/job"), null);
  assert.equal(boardFromUrl("not a url"), null);
});

test("only postings inside the window come back, newest first", async () => {
  stubGreenhouse([
    { title: "Product Manager", hours: 2 },
    { title: "Data Engineer", hours: 40 },
    { title: "Designer", hours: 0.5 },
  ]);
  const result = await expandBoards({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/999"],
    freshness_hours: 24,
  });

  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Designer", "Product Manager"],
  );
  assert.equal(result.meta.postings_seen, 3);
  assert.equal(result.meta.fresh, 2);
});

test("every result is high confidence, because the ATS supplied the timestamp", async () => {
  stubGreenhouse([{ title: "Product Manager", hours: 1 }]);
  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"] });
  assert.equal(result.jobs[0].freshness_confidence, "high");
  assert.equal(result.jobs[0].source, "greenhouse");
});

test("many hits at one company expand that board only once", async () => {
  const seen = stubGreenhouse([{ title: "Product Manager", hours: 1 }]);
  await expandBoards({
    urls: [
      "https://job-boards.greenhouse.io/acme/jobs/1",
      "https://job-boards.greenhouse.io/acme/jobs/2",
      "https://boards.greenhouse.io/acme/jobs/3",
    ],
    defer_salary: true,
  });
  assert.equal(seen.length, 1, "one request per board, not per URL");
});

test("a role filter matches on every word, not the whole string", async () => {
  stubGreenhouse([
    { title: "Senior Product Manager, Growth", hours: 1 },
    { title: "Data Engineer", hours: 1 },
  ]);
  const result = await expandBoards({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
    roles: ["Product Manager"],
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Senior Product Manager, Growth"],
  );
});

test("titleMatches needs all words present, in any order", () => {
  assert.equal(titleMatches("Senior Product Manager, Growth", ["product manager"]), true);
  assert.equal(titleMatches("Manager of Product", ["product manager"]), true);
  assert.equal(titleMatches("Product Designer", ["product manager"]), false);
  assert.equal(titleMatches("anything", []), true);
});

test("URLs with no supported board explain why, rather than failing silently", async () => {
  const result = await expandBoards({ urls: ["https://recruiting.paylocity.com/Recruiting/jobs/Apply/1"] });
  assert.equal(result.jobs.length, 0);
  assert.match(result.warnings.join(" "), /publish a whole board with publish timestamps/);
});

test("an undated posting is never presented as fresh", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({ jobs: [{ title: "Mystery", company_name: "Acme", absolute_url: "https://x.test/a/b" }] }),
      text: async () => "",
    }) as Response) as typeof fetch;

  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"] });
  // Returned, because 26 of the 54 sources publish no timestamp and dropping
  // them silently loses whole platforms — but never dressed up as recent.
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0]!.posted_at, null, "no date is reported as no date");
  assert.equal(result.jobs[0]!.freshness_confidence, "low");
});

test("a strictly dated set is still available on request", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({ jobs: [{ title: "Mystery", company_name: "Acme", absolute_url: "https://x.test/a/b" }] }),
      text: async () => "",
    }) as Response) as typeof fetch;
  const result = await expandBoards({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
    include_undated: false,
  });
  assert.equal(result.jobs.length, 0, "false still means only dated postings");
});

test("a board with nothing new says so", async () => {
  stubGreenhouse([{ title: "Old Role", hours: 500 }]);
  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"], freshness_hours: 24 });
  assert.equal(result.jobs.length, 0);
  assert.match(result.warnings.join(" "), /No postings.*requested freshness/);
});

test("the same role posted once per location is collapsed", async () => {
  // One role, three location-specific posting ids: distinct URLs, one job.
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({
        jobs: [0, 1, 2].map((i) => ({
          title: "Senior Strategist, Programmatic",
          company_name: "Power Digital",
          absolute_url: `https://job-boards.greenhouse.io/pd/jobs/${i}`,
          location: { name: "Remote" },
          first_published: hoursAgo(2),
        })),
      }),
      text: async () => "",
    }) as Response) as typeof fetch;

  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/pd/jobs/0"] });
  assert.equal(result.jobs.length, 1);
  assert.match(result.warnings.join(" "), /Collapsed 2 duplicate/);
});

test("genuinely different roles at one company are kept apart", async () => {
  stubGreenhouse([
    { title: "Customer Success Manager - Guadalajara", hours: 6 },
    { title: "Customer Success Manager - Monterrey", hours: 6 },
  ]);
  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/clara/jobs/1"] });
  assert.equal(result.jobs.length, 2);
});

test("Workday's prose dates are parsed, and vague ones refused", async () => {
  const { parseWorkdayPostedOn } = await import("../src/core/expandBoards.js");
  const now = Date.parse("2026-08-24T12:00:00Z");
  const days = (iso: string | null) => (iso ? Math.round((now - Date.parse(iso)) / 86400000) : null);

  assert.equal(days(parseWorkdayPostedOn("Posted Today", now)), 0);
  assert.equal(days(parseWorkdayPostedOn("Posted Yesterday", now)), 1);
  assert.equal(days(parseWorkdayPostedOn("Posted 2 Days Ago", now)), 2);
  assert.equal(days(parseWorkdayPostedOn("Posted 30 Days Ago", now)), 30);
  // "30+" is an open-ended bucket, so calling it exactly 30 would be a guess.
  assert.equal(parseWorkdayPostedOn("Posted 30+ Days Ago", now), null);
  assert.equal(parseWorkdayPostedOn(undefined, now), null);
});

test("a day-resolution source is reported as medium confidence, not high", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      // The detail page states the day, which is what a Workday posting's date rests on once read.
      json: async () =>
        urlOf(input).includes("/job/")
          ? { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } }
          : {
              jobPostings: [
                { title: "Engineer", externalPath: "/job/x", locationsText: "Remote", postedOn: "Posted Today" },
              ],
            },
      text: async () => "",
    }) as Response) as typeof fetch;

  const result = await expandBoards({ boards: [{ source: "workday", token: "acme.wd5/acme_careers" }] });
  assert.equal(result.jobs.length, 1);
  // It cannot support an hours-old claim, so it must not claim high confidence.
  assert.equal(result.jobs[0].freshness_confidence, "medium");
});

test("a Workday board names its company the way every other source does", async () => {
  // The tenant went through raw, so the report read "adient" and "ecolab"
  // beside "Adient"-cased names from every other platform.
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({
        jobPostings: [
          { title: "Engineer", externalPath: "/job/x", locationsText: "Riverside MO", postedOn: "Posted Today" },
        ],
      }),
      text: async () => "",
    }) as Response) as typeof fetch;

  const result = await expandBoards({ boards: [{ source: "workday", token: "adient.wd3/external" }] });
  assert.equal(result.jobs[0].company, "Adient");
});

test("a Workday posting URL yields its tenant and site", () => {
  assert.deepEqual(
    boardFromUrl("https://aderant.wd5.myworkdayjobs.com/en-US/aderant_external_careers/job/Auckland/Engineer_REQ-1"),
    { source: "workday", token: "aderant.wd5/aderant_external_careers" },
  );
});

test("join.com jobs are read out of the embedded Next.js payload", async () => {
  const { parseNextData } = await import("../src/core/expandBoards.js");
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        initialState: { jobs: { items: [{ id: "1", title: "Engineer", createdAt: "2026-08-20T10:00:00Z" }] } },
      },
    },
  })}</script>`;
  const data = parseNextData(html);
  const items = rec(rec(rec(rec(data?.props).pageProps).initialState).jobs).items;
  assert.equal(rec(list(items)[0]).title, "Engineer");
  assert.equal(parseNextData("<html>no payload</html>"), null);
});

test("Personio's XML feed yields positions with createdAt", async () => {
  const { parsePersonioXml } = await import("../src/core/expandBoards.js");
  const xml = `<positions>
    <position><id>2742319</id><name>Marketing Manager</name><createdAt>2026-08-05T10:22:57+00:00</createdAt><office>Berlin</office><jobDescription>&lt;p&gt;Do things&lt;/p&gt;</jobDescription></position>
    <position><id>9</id><name>Analyst</name><createdAt>2026-06-30T09:53:09+00:00</createdAt><office>Remote</office><jobDescription></jobDescription></position>
  </positions>`;
  const positions = parsePersonioXml(xml);
  assert.equal(positions.length, 2);
  assert.equal(positions[0].name, "Marketing Manager");
  assert.equal(positions[0].createdAt, "2026-08-05T10:22:57+00:00");
});

test("board URLs resolve for the newly supported platforms", () => {
  assert.deepEqual(boardFromUrl("https://join.com/companies/adcell/1660-trainee"), { source: "join", token: "adcell" });
  assert.deepEqual(boardFromUrl("https://add2-gmbh.jobs.personio.de/job/2742319"), {
    source: "personio",
    token: "add2-gmbh",
  });
  assert.deepEqual(boardFromUrl("https://jobs.jobvite.com/adeptgroup/job/oYkezfwP"), {
    source: "jobvite",
    token: "adeptgroup",
  });
  // jobs.jobvite.com/job/<id> carries no company in the path — not a board token.
  assert.equal(boardFromUrl("https://jobs.jobvite.com/job/oYkezfwP"), null);
  assert.equal(boardFromUrl("https://jobs.jobvite.com/job"), null);
  assert.deepEqual(
    boardFromUrl(
      "https://recruiting2.ultipro.com/ada1005adamc/JobBoard/298dfc8d-0342-49c0-a4dc-8a2c3497b3bd/OpportunityDetail?opportunityId=x",
    ),
    { source: "ultipro", token: "ada1005adamc/298dfc8d-0342-49c0-a4dc-8a2c3497b3bd" },
  );
  assert.deepEqual(
    boardFromUrl(
      "https://recruiting.paylocity.com/recruiting/jobs/All/8759d8d9-b6f5-49b5-b817-f3c4f69a25ed/ADC/Available-Positions",
    ),
    { source: "paylocity", token: "8759d8d9-b6f5-49b5-b817-f3c4f69a25ed" },
  );
});

test("pay is fetched for the survivors, since board listings omit it", async () => {
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    requested.push(url);
    // The board listing carries no pay at all.
    if (url.includes("/boards/acme/jobs") && !/jobs\/\d+$/.test(url)) {
      return {
        status: 200,
        ok: true,
        url,
        text: async () => "",
        json: async () => ({
          jobs: [
            {
              title: "QA Engineer",
              company_name: "Acme",
              absolute_url: "https://job-boards.greenhouse.io/acme/jobs/7",
              location: { name: "Remote" },
              first_published: hoursAgo(2),
            },
          ],
        }),
      } as Response;
    }
    // The posting itself states it.
    return {
      status: 200,
      ok: true,
      url,
      text: async () => "",
      json: async () => ({
        content: "&lt;p&gt;The range is $135,000-$170,000 per year.&lt;/p&gt;",
      }),
    } as Response;
  }) as typeof fetch;

  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"] });
  assert.equal(result.jobs[0].salary, "$135,000-$170,000 per year");
  assert.ok(
    requested.some((u) => /jobs\/7$/.test(u)),
    "it must open the posting to find pay",
  );
});

test("defer_salary: true skips the extra request", async () => {
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requested.push(urlOf(input));
    return {
      status: 200,
      ok: true,
      url: urlOf(input),
      text: async () => "",
      json: async () => ({
        jobs: [
          {
            title: "QA Engineer",
            company_name: "Acme",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/7",
            location: { name: "Remote" },
            first_published: hoursAgo(2),
          },
        ],
      }),
    } as Response;
  }) as typeof fetch;

  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"], defer_salary: true });
  assert.equal(result.jobs[0].salary, null);
  assert.equal(requested.length, 1);
});

test("board tokens are made presentable without guessing", async () => {
  const { companyFromToken } = await import("../src/core/expandBoards.js");
  assert.equal(companyFromToken("finni-health"), "Finni Health");
  assert.equal(companyFromToken("prominent_edge"), "Prominent Edge");
  // No separators to work from, so it is left alone rather than mis-split.
  assert.equal(companyFromToken("redcellpartners"), "Redcellpartners");
  // Existing capitalisation is respected.
  assert.equal(companyFromToken("ADCEnergy"), "ADCEnergy");
});

test("ADP requisitions are read with their post dates", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      text: async () => "",
      json: async () => ({
        jobRequisitions: [
          {
            itemID: "9205227542328_1",
            requisitionTitle: "Flagger Supervisor",
            postDate: hoursAgo(5),
            requisitionLocations: [{ nameCode: { shortName: " Kingston, NY, US" } }],
          },
        ],
      }),
    }) as Response) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "adp", token: "33574b24-a1c3-467a-bbff-bb9062661715" }],
    defer_salary: true,
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].title, "Flagger Supervisor");
  assert.equal(result.jobs[0].freshness_confidence, "high");
  assert.equal(result.jobs[0].location, "Kingston, NY, US");
  assert.match(result.jobs[0].apply_url, /cid=33574b24.*jobId=9205227542328_1/);
});

test("an ADP career URL yields its cid", () => {
  assert.deepEqual(
    boardFromUrl(
      "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=33574b24-a1c3-467a-bbff-bb9062661715",
    ),
    { source: "adp", token: "33574b24-a1c3-467a-bbff-bb9062661715" },
  );
  // No cid means no board to expand.
  assert.equal(boardFromUrl("https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html"), null);
});

test("a posting dated in the future is a broken feed, not a fresh job", async () => {
  stubGreenhouse([
    { title: "From the future", hours: -48 },
    { title: "Real", hours: 2 },
  ]);
  const result = await expandBoards({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
    defer_salary: true,
  });
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["Real"],
  );
});

test("a small clock skew is tolerated rather than treated as future-dated", async () => {
  // Minutes ahead is drift between systems; days ahead is a bad feed.
  stubGreenhouse([{ title: "Slightly ahead", hours: -0.2 }]);
  const result = await expandBoards({
    urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
    defer_salary: true,
  });
  assert.equal(result.jobs.length, 1);
});

// A board that 404s and a board with no openings both yielded zero postings and
// were reported identically, so a broken expansion was indistinguishable from a
// company that simply is not hiring.
test("an unreachable board is reported separately from an empty one", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    // Ashby: one token 404s, the other returns a real but empty board.
    if (url.includes("/gone")) return new Response("no", { status: 404 });
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    const result = await expandBoards({
      urls: [
        "https://jobs.ashbyhq.com/gone/11111111-1111-1111-1111-111111111111",
        "https://jobs.ashbyhq.com/quiet/22222222-2222-2222-2222-222222222222",
      ],
      freshness_hours: 24,
    });

    const gone = result.meta.boards.find((b) => b.token === "gone");
    const quiet = result.meta.boards.find((b) => b.token === "quiet");
    assert.equal(gone?.reachable, false, "a 404 board is not reachable");
    assert.equal(quiet?.reachable, true, "an empty board is still reachable");

    const unreadable = result.warnings.find((w) => w.includes("could not be read"));
    const empty = result.warnings.find((w) => w.includes("list no postings"));
    assert.ok(unreadable?.includes("gone"), "the 404 board is named as unreadable");
    assert.ok(!unreadable?.includes("quiet"), "the empty board is not called unreadable");
    assert.ok(empty?.includes("quiet"), "the empty board is named as empty");
    assert.ok(!empty?.includes("gone"), "the 404 board is not called empty");
  } finally {
    globalThis.fetch = original;
  }
});

// --- Board token vs company display name ------------------------------------
// Real miss: Novara's Lever API is served at "novara" while the board names the
// company "Novara". attachSalaries built the API URL from the display name, so
// every such posting 404'd into a silent catch and lost its salary.

test("the board token comes from the URL, not the company's display name", () => {
  const board = boardFromUrl("https://jobs.lever.co/novara/01ba17b0-4808-401f-baa3-f5b93b672902");
  assert.equal(board?.token, "novara");
  assert.notEqual(board?.token, "Novara");
});

test("tokens survive names that would not round-trip through a display name", () => {
  assert.equal(
    boardFromUrl("https://job-boards.greenhouse.io/paretocaptiveservicesllc/jobs/4705528006")?.token,
    "paretocaptiveservicesllc",
  );
  assert.equal(boardFromUrl("https://job-boards.greenhouse.io/alphafmcroles/jobs/8729829002")?.token, "alphafmcroles");
});

// --- find_jobs expands boards itself ----------------------------------------
// find_jobs is documented as running the methodology end to end, but it never
// called expandBoards — so it could not return anything published today, and a
// run that missed everything still looked successful.

test("find_jobs expands the boards behind its search hits", async () => {
  const { findJobs } = await import("../src/core/findJobs.js");

  // A provider that returns one stale Greenhouse hit and nothing else. Search
  // ranking behaves exactly like this: it surfaces the company, never the
  // posting that went up an hour ago.
  const provider = {
    name: "stub",
    concurrency: 1,
    async search() {
      return [
        {
          url: "https://job-boards.greenhouse.io/stubco/jobs/1",
          title: "QA Engineer at StubCo",
          snippet: "",
          source: "greenhouse",
        },
      ];
    },
    async close() {},
  };

  const expandedUrls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    // The board request is the thing under test: it proves the stale hit was
    // treated as a pointer to a board rather than as a job.
    if (url.includes("boards-api.greenhouse.io")) {
      expandedUrls.push(url);
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    await findJobs(
      { roles: ["QA Engineer"], freshness_hours: 168 },
      {
        provider,
        skipLiveness: true,
        sweep: (async () => ({
          jobs: [],
          warnings: [],
          meta: { boards_read: 0, slice_total: 0, pages: 0, exhausted: true, elapsed_ms: 0 },
        })) as never,
        vendorSearch: (async () => ({
          jobs: [],
          boards: [],
          warnings: [],
          meta: { queries: 0, platforms: [], elapsed_ms: 0, exhausted: true, per_platform: {} },
        })) as never,
      },
    );
  } catch {
    // The stub network makes the run itself fail; only the attempt matters.
  } finally {
    globalThis.fetch = original;
  }

  assert.ok(expandedUrls.length > 0, "find_jobs never asked for the board behind its hit");
  assert.ok(
    expandedUrls.some((u) => u.includes("stubco")),
    `expected the stubco board to be fetched, got ${JSON.stringify(expandedUrls)}`,
  );
});

// --- Platforms added from the public-dataset survey --------------------------
// The dataset records JazzHR's 145,000 postings and isolved's 14,000 as undated.
// That is its crawler, not the platform: both emit a schema.org datePosted on
// the posting page, which the enricher reads. Rejecting a platform on a
// second-hand claim would have cost 4,776 and 3,160 companies respectively.

test("Oracle HCM tokens carry both tenant host and career site", () => {
  const board = boardFromUrl(
    "https://alleghenycollege-ibwwjb.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/224",
  );
  assert.equal(board?.source, "oracle");
  assert.equal(board?.token, "alleghenycollege-ibwwjb.fa.ocs.oraclecloud.com:CX_1");
});

test("an Oracle URL with no site falls back to the default site", () => {
  const board = boardFromUrl("https://acme-xy.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/job/9");
  assert.equal(board?.token, "acme-xy.fa.ocs.oraclecloud.com:CX_1");
});

test("JazzHR and isolved take their token from the subdomain", () => {
  assert.deepEqual(boardFromUrl("https://10pearls.applytojob.com/apply/3jbnEGJNrN/Senior-Desktop-Support-Engineer"), {
    source: "jazzhr",
    token: "10pearls",
  });
  assert.deepEqual(boardFromUrl("https://shepherdofthevalley.isolvedhire.com/jobs/1842942"), {
    source: "isolved",
    token: "shepherdofthevalley",
  });
});

// --- A refused board is not an empty one ------------------------------------
// Performant's Workday tenant answers 403 "permission denied" on the CXS API.
// fetchWorkday broke out of its paging loop on any non-ok response and returned
// [], so expand_boards reported reachable: true with 0 postings — indis-
// tinguishable from a company that simply is not hiring.

test("Workday tokens keep tenant and site together", () => {
  assert.deepEqual(
    boardFromUrl("https://performant.wd1.myworkdayjobs.com/en-US/Performant/job/United-States-Remote/X_R-1"),
    { source: "workday", token: "performant.wd1/Performant" },
  );
});

// --- JobScore, nearly rejected on a wrong field name -------------------------
// A survey of a public dataset suggested JobScore's feed carried no date. It
// carries three; the field is `opened_date`, not the `posted_at` or `created_at`
// that was looked for. Reading a platform's own payload beats assuming its
// field names — the feed also states pay and an explicit remote flag.

test("JobScore board tokens come from the careers path", () => {
  assert.deepEqual(boardFromUrl("https://careers.jobscore.com/careers/accelmarketingsolutionsinc/feed"), {
    source: "jobscore",
    token: "accelmarketingsolutionsinc",
  });
  // Its apply links carry the job in a query string and name no company.
  assert.equal(boardFromUrl("https://careers.jobscore.com/apply_flow/applications/go?job_id=x")?.source, undefined);
});

test("a BambooHR board token is read from its subdomain", () => {
  assert.deepEqual(boardFromUrl("https://addigy.bamboohr.com/careers/35"), { source: "bamboohr", token: "addigy" });
  assert.equal(boardFromUrl("https://www.bamboohr.com/careers/35"), null);
});

test("BambooHR postings take their date and pay from the detail endpoint", async () => {
  // The listing states no date at all; both come from /detail. Fetching only
  // the listing would date every BambooHR posting null and reject the platform,
  // which is exactly the mistake this integration exists to correct.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const body = url.endsWith("/list")
      ? {
          meta: { totalCount: 1 },
          result: [{ id: "90", jobOpeningName: "QA Engineer", locationType: "0", isRemote: null }],
        }
      : {
          result: {
            jobOpening: {
              jobOpeningShareUrl: "https://tctnetwork.bamboohr.com/careers/90",
              datePosted: "2026-08-14",
              compensation: "$55,000 to $65,000 annually",
              location: { city: "Akron", state: "Ohio", addressCountry: "United States" },
            },
          },
        };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "bamboohr", token: "tctnetwork" }],
    roles: ["QA Engineer"],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "QA Engineer");
  assert.ok(job, "the posting should survive the board expansion");
  assert.equal(job!.posted_at, "2026-08-14");
  assert.equal(job!.location, "Akron, Ohio, United States");
  assert.match(String(job!.salary), /55,000/);
});

test("BambooHR compensation that states no figure yields no salary", () => {
  // Real boards put "TBD" and "Volunteer (unpaid)" in this field. Reporting
  // either as pay would be worse than reporting nothing.
  for (const stated of ["TBD", "Volunteer (unpaid)", ""]) {
    assert.equal(extractSalary(stated), "", `"${stated}" should not read as pay`);
  }
});

test("a BambooHR location is built from whichever shape the posting uses", () => {
  assert.equal(
    bambooLocation({ location: { city: "Akron", state: "Ohio", addressCountry: "United States" } }),
    "Akron, Ohio, United States",
  );
  // Postings with no street address carry an atsLocation instead.
  assert.equal(bambooLocation({ location: { city: null }, atsLocation: { country: "Argentina" } }), "Argentina");
  assert.equal(bambooLocation({}), "");
});

test("an ApplicantPro board token is read from its subdomain", () => {
  assert.deepEqual(boardFromUrl("https://harneydh.applicantpro.com/jobs/4162010"), {
    source: "applicantpro",
    token: "harneydh",
  });
  assert.equal(boardFromUrl("https://www.applicantpro.com/openings/harneydh"), null);
});

test("an ApplicantPro board is addressed by the numeric id in its page", () => {
  assert.equal(
    applicantProDomainId("{ componentData: { organizationId : 9154, domainId : 11796, getParams :"),
    "11796",
  );
  assert.equal(applicantProDomainId("<html>no bootstrap here</html>"), null);
});

test("ApplicantPro pay keeps one-sided ranges and marks currency only for US postings", () => {
  assert.equal(
    applicantProPay({ minSalary: "40.47", maxSalary: "54.39", payTypeFrame: "per hour", iso3: "USA" }),
    "$40.47 - $54.39 per hour",
  );
  // Boards routinely state a floor and no ceiling.
  assert.equal(
    applicantProPay({ minSalary: "26.90", maxSalary: "", payTypeFrame: "per hour", iso3: "USA" }),
    "from $26.90 per hour",
  );
  // No currency is stated anywhere in the payload, so a non-US posting gets no
  // dollar sign rather than a wrong one.
  assert.equal(
    applicantProPay({ minSalary: "80,000", maxSalary: "95,000", payTypeFrame: "per year", iso3: "CAN" }),
    "80,000 - 95,000 per year",
  );
  assert.equal(applicantProPay({ minSalary: "", maxSalary: "" }), null);
});

test("ApplicantPro postings take date, workplace type and pay from the board feed", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const body = url.includes("/core/jobs/")
      ? JSON.stringify({
          data: {
            jobs: [
              {
                id: 4162010,
                title: "QA Analyst",
                jobUrl: "https://harneydh.applicantpro.com/jobs/4162010",
                startDateRef: "Jul 29, 2026",
                workplaceType: "Remote",
                jobLocation: "557 West Washington Street, Burns, OR, USA",
                iso3: "USA",
                minSalary: "57,603.52",
                maxSalary: "77,396.80",
                payTypeFrame: "per year",
              },
            ],
          },
        })
      : "{ componentData: { domainId : 11796, } }";
    return { ok: true, status: 200, text: async () => body } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "applicantpro", token: "harneydh" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "QA Analyst");
  assert.ok(job, "the posting should survive the board expansion");
  assert.equal(job!.posted_at, "2026-07-29");
  // The platform states remoteness outright, and the location names a street.
  // Reading the words instead would call this job onsite.
  assert.equal(job!.remote, true);
  assert.equal(job!.salary, "$57,603.52 - $77,396.80 per year");
});

test("isolved postings carry their titles and dates from the shared ApplicantPro feed", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    const body = url.includes("/core/jobs/")
      ? JSON.stringify({
          data: {
            jobs: [
              {
                id: 1909335,
                title: "Brand & Marketing Manager",
                jobUrl: "https://galtrx.isolvedhire.com/jobs/1909335",
                startDateRef: "Nov 20, 2026",
                workplaceType: "Onsite",
                jobLocation: "Atlanta, GA, USA",
                iso3: "USA",
              },
            ],
          },
        })
      : "{ componentData: { domainId : 8920, } }";
    return { ok: true, status: 200, text: async () => body } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "isolved", token: "galtrx" }],
    roles: ["marketing manager"],
    freshness_hours: 24 * 365 * 20,
  });
  const job = result.jobs.find((j) => j.title === "Brand & Marketing Manager");
  assert.ok(job, "a titled isolved posting should match its role");
  assert.equal(job!.posted_at, "2026-11-20");
  assert.equal(job!.apply_url, "https://galtrx.isolvedhire.com/jobs/1909335");
  assert.ok(
    asked.every((url) => url.startsWith("https://galtrx.isolvedhire.com/")),
    "isolved boards are read on their own host",
  );
});

test("an UltiPro board that lives only on recruiting.ultipro.com is read there", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.startsWith("https://recruiting2.ultipro.com/")) {
      return { ok: false, status: 404, text: async () => "Not Found", json: async () => ({}) } as unknown as Response;
    }
    const body = { opportunities: [{ Id: "abc", Title: "Payroll Specialist", PostedDate: "2026-12-20T15:00:00Z" }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "ultipro", token: "COO5000COOP/609ec056-be55-474e-9859-a522bc040aca" }],
    roles: ["payroll specialist"],
    freshness_hours: 24 * 365 * 20,
  });
  const job = result.jobs.find((j) => j.title === "Payroll Specialist");
  assert.ok(job, "the board should be read on the host that serves it");
  assert.equal(
    job!.apply_url,
    "https://recruiting.ultipro.com/COO5000COOP/JobBoard/609ec056-be55-474e-9859-a522bc040aca/OpportunityDetail?opportunityId=abc",
  );
});

test("an UltiPro board with more than 100 postings is read to its stated total", async () => {
  const skips: number[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const skip = (JSON.parse(init?.body as string) as { opportunitySearch: { Skip: number } }).opportunitySearch.Skip;
    skips.push(skip);
    const count = Math.min(100, 103 - skip);
    const body = {
      totalCount: 103,
      opportunities: Array.from({ length: count }, (_, i) => ({
        Id: `id-${skip + i}`,
        Title: `Payroll Specialist ${skip + i}`,
        PostedDate: "2026-12-20T15:00:00Z",
      })),
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "ultipro", token: "ACME1000/6bd3d301-045d-403b-a42f-c23b64fa8249" }],
    roles: ["payroll specialist"],
    freshness_hours: 24 * 365 * 20,
    limit: 500,
  });
  assert.deepEqual(skips, [0, 100]);
  assert.equal(result.jobs.length, 103);
});

test("Trakstar board tokens are read from both its hosts", () => {
  assert.deepEqual(boardFromUrl("https://sunsetsignsoc.hire.trakstar.com/jobs/fk0p5a4"), {
    source: "trakstar",
    token: "sunsetsignsoc",
  });
  // Trakstar was Recruiterbox, and its own feeds still link the old domain.
  assert.deepEqual(boardFromUrl("https://getharvest.recruiterbox.com/jobs/fk0csr/?apply=true"), {
    source: "trakstar",
    token: "getharvest",
  });
});

test("a Trakstar feed item yields a dated posting on the live host", async () => {
  const xml = `<rss><channel><item>
    <title>Sign Designer</title>
    <link>http://sunsetsignsoc.recruiterbox.com/jobs/fk0p5a4</link>
    <description>&lt;p&gt;Remote considered&lt;/p&gt;</description>
    <pubDate>Wed, 28 Jan 2026 00:00:00 +0530</pubDate>
    <job:locationCity>Anaheim</job:locationCity>
    <job:locationState>California</job:locationState>
    <job:locationCountry>United States</job:locationCountry>
  </item></channel></rss>`;
  globalThis.fetch = (async () => ({ ok: true, status: 200, text: async () => xml }) as Response) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "trakstar", token: "sunsetsignsoc" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "Sign Designer");
  assert.ok(job, "the feed item should survive the board expansion");
  assert.equal(job!.location, "Anaheim, California, United States");
  // +0530 midnight is the previous day in UTC; the feed dates by day only.
  assert.equal(job!.posted_at, "2026-01-27");
  // The old host still appears in the feed, but only the live one serves.
  assert.equal(job!.apply_url, "https://sunsetsignsoc.hire.trakstar.com/jobs/fk0p5a4");
  assert.equal(job!.remote, true);
});

test("a Trakstar feed with no items is an empty board, not a broken one", () => {
  assert.deepEqual(parseTrakstarFeed("<rss><channel></channel></rss>"), []);
});

test("a Pinpoint board token is read from its subdomain", () => {
  assert.deepEqual(boardFromUrl("https://photonic.pinpointhq.com/en/postings/1995ce7d"), {
    source: "pinpoint",
    token: "photonic",
  });
});

test("Pinpoint prefers its structured pay fields to its prose", () => {
  assert.equal(
    pinpointPay({
      compensation_minimum: "80000",
      compensation_maximum: "95000",
      compensation_currency: "GBP",
      compensation_frequency: "annual",
    }),
    "80000 - 95000 GBP annual",
  );
  // The prose is the fallback, and it carries the currency the fields would have.
  assert.equal(
    pinpointPay({
      compensation: "The base annual salary range is $158,200 to $217,600 CAD.",
      compensation_visible: true,
    }),
    "$158,200 to $217,600 CAD",
  );
  // An employer who chose to hide pay should not have it scraped back out.
  assert.equal(pinpointPay({ compensation: "$100,000 to $120,000", compensation_visible: false }), null);
  assert.equal(pinpointPay({}), null);
});

test("Pinpoint dates a posting from its page, since the board feed states none", async () => {
  const page = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "Test Engineer",
    datePosted: "2026-07-31T09:00:00+00:00",
  })}</script>`;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const body = url.endsWith("/postings.json")
      ? JSON.stringify({
          data: [
            {
              id: "1",
              title: "Test Engineer",
              url: "https://photonic.pinpointhq.com/en/postings/abc",
              workplace_type: "remote",
              workplace_type_text: "Remote",
              location: { city: "Coquitlam", name: "British Columbia, Canada" },
              compensation_visible: true,
              compensation: "$130,000 to $150,000 CAD",
            },
          ],
        })
      : page;
    return { ok: true, status: 200, text: async () => body } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "pinpoint", token: "photonic" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "Test Engineer");
  assert.ok(job, "the posting should survive the board expansion");
  assert.equal(job!.posted_at, "2026-07-31T09:00:00.000Z");
  assert.equal(job!.remote, true);
  assert.equal(job!.salary, "$130,000 to $150,000 CAD");
});

test("Teamtailor and Recruitee board tokens are read from their subdomains", () => {
  assert.deepEqual(boardFromUrl("https://footasylum.teamtailor.com/jobs/8265658-talent-acquisition-specialist"), {
    source: "teamtailor",
    token: "footasylum",
  });
  assert.deepEqual(boardFromUrl("https://rebuy.recruitee.com/o/senior-data-scientist"), {
    source: "recruitee",
    token: "rebuy",
  });
  // Recruitee's own support site is not a board.
  assert.equal(boardFromUrl("https://support.recruitee.com/en/articles/1066242"), null);
});

test("a Teamtailor feed states remoteness rather than leaving it to be guessed", () => {
  const items = parseTeamtailorFeed(`<rss><channel>
    <item><title>Sales Assistant</title><link>https://x.teamtailor.com/jobs/1</link>
      <pubDate>Tue, 25 Aug 2026 10:41:58 +0100</pubDate><remoteStatus>none</remoteStatus>
      <tt:locations><tt:location><tt:city>Llanelli</tt:city><tt:country>United Kingdom</tt:country></tt:location></tt:locations>
    </item>
    <item><title>Engineer</title><link>https://x.teamtailor.com/jobs/2</link>
      <pubDate>Tue, 25 Aug 2026 10:41:58 +0100</pubDate><remoteStatus>hybrid</remoteStatus>
      <tt:locations><tt:location><tt:city>Rochdale</tt:city><tt:country>United Kingdom</tt:country></tt:location></tt:locations>
    </item>
  </channel></rss>`);
  assert.equal(items.length, 2);
  assert.equal(items[0].remoteStatus, "none");
  assert.equal(items[0].city, "Llanelli");
  assert.equal(items[1].remoteStatus, "hybrid");
});

test("Recruitee pay keeps its stated currency and period, and one-sided ranges", () => {
  assert.equal(
    recruiteePay({ min: "4850", max: "5350", currency: "PLN", period: "month" }),
    "4850 - 5350 PLN per month",
  );
  // A currency this tool would otherwise never guess right.
  assert.equal(recruiteePay({ min: null, max: "16", currency: "USD", period: "hour" }), "up to 16 USD per hour");
  assert.equal(recruiteePay({ min: "16", max: null, currency: "USD", period: "hour" }), "from 16 USD per hour");
  assert.equal(recruiteePay({ max: null, min: null, period: null, currency: null }), null);
  assert.equal(recruiteePay(null), null);
});

test("a Recruitee offer is dated by when it was published, not drafted", async () => {
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          offers: [
            {
              title: "Senior Data Scientist",
              created_at: "2026-08-04 07:42:06 UTC",
              published_at: "2026-08-12 08:21:42 UTC",
              location: "Berlin, Berlin, Germany",
              remote: false,
              careers_url: "https://rebuy.recruitee.com/o/senior-data-scientist",
              salary: { min: "120", max: "140", currency: "EUR", period: "hour" },
            },
          ],
        }),
    }) as Response) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "recruitee", token: "rebuy" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "Senior Data Scientist");
  assert.ok(job, "the offer should survive the board expansion");
  // created_at is eight days earlier; the question being asked is when it went live.
  assert.equal(job!.posted_at, "2026-08-12T08:21:42.000Z");
  assert.equal(job!.salary, "120 - 140 EUR per hour");
  assert.equal(job!.remote, false);
});

test("Workable board tokens are read from both its hosts", () => {
  assert.deepEqual(boardFromUrl("https://apply.workable.com/wantable-careers/"), {
    source: "workable",
    token: "wantable-careers",
  });
  assert.deepEqual(boardFromUrl("https://hotjar.workable.com/jobs/123"), { source: "workable", token: "hotjar" });
  // A bare posting link names no account, so it cannot say whose board it is.
  assert.equal(boardFromUrl("https://apply.workable.com/j/1E25CD145B"), null);
});

test("a Workable job repeated per location collapses to the most specific row", () => {
  // A real board returned 77 rows for 65 jobs this way. The rows differ only in
  // city and state, so ordinary de-duplication keeps all of them.
  const collapsed = collapseWorkableJobs([
    { shortcode: "1E25CD145B", title: "Account Executive", city: "", state: "", country: "South Africa" },
    { shortcode: "1E25CD145B", title: "Account Executive", city: "", state: "Gauteng", country: "South Africa" },
    {
      shortcode: "1E25CD145B",
      title: "Account Executive",
      city: "Cape Town",
      state: "Western Cape",
      country: "South Africa",
    },
    { shortcode: "OTHER", title: "Bookkeeper", city: "Durban", state: "", country: "South Africa" },
  ]);
  assert.equal(collapsed.length, 2);
  const exec = collapsed.find((j) => j.shortcode === "1E25CD145B");
  assert.equal(exec!.city, "Cape Town", "the row naming a city says more than the one naming only a country");
});

test("a Workable posting is dated when it went live and named by the feed", async () => {
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          name: "Exec",
          jobs: [
            {
              shortcode: "ABC123",
              title: "QA Engineer",
              published_on: "2026-08-09",
              created_at: "2026-07-01",
              city: "San Francisco",
              state: "California",
              country: "United States",
              telecommuting: true,
              url: "https://apply.workable.com/j/ABC123",
              description: "<p>We pay $120,000 - $150,000 per year</p>",
            },
          ],
        }),
    }) as Response) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "workable", token: "exec" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "QA Engineer");
  assert.ok(job, "the posting should survive the board expansion");
  // created_at is five weeks earlier; the question is when it went live.
  assert.equal(job!.posted_at, "2026-08-09");
  // The feed names the employer, which beats un-slugging the token.
  assert.equal(job!.company, "Exec");
  // Stated remote despite naming a city — reading the location would say onsite.
  assert.equal(job!.remote, true);
  assert.match(String(job!.salary), /120,000/);
});

test("a malformed row in a board feed does not discard the board's valid postings", async (t) => {
  // Every feed is narrowed through records() at the boundary, so a null or a
  // string where a posting should be is dropped rather than thrown on — which
  // previously reported the whole board unreadable and lost every real job.
  const valid = {
    id: "90",
    shortcode: "ABC123",
    title: "QA Engineer",
    jobOpeningName: "QA Engineer",
    url: "https://example.test/j/ABC123",
    careers_url: "https://example.test/o/qa-engineer",
    jobUrl: "https://example.test/jobs/90",
    published_on: "2026-08-09",
    published_at: "2026-08-09T00:00:00Z",
    startDateRef: "Aug 9, 2026",
    location: { name: "Remote", city: "" },
  };
  const rows = [null, "not a posting", 42, valid];
  const feeds: Array<{ source: BoardSource; token: string; body: (url: string) => unknown }> = [
    { source: "workable", token: "exec", body: () => ({ name: "Exec", jobs: rows }) },
    { source: "recruitee", token: "acme", body: () => ({ offers: rows }) },
    {
      source: "pinpoint",
      token: "photonic",
      body: (url) => (url.endsWith("/postings.json") ? { data: rows } : "<html></html>"),
    },
    {
      source: "bamboohr",
      token: "tct",
      body: (url) => (url.endsWith("/list") ? { result: rows } : { result: { jobOpening: {} } }),
    },
    {
      source: "applicantpro",
      token: "harneydh",
      body: (url) =>
        url.includes("/core/jobs/") ? { data: { jobs: rows } } : "{ componentData: { domainId : 11796, } }",
    },
  ];
  for (const feed of feeds) {
    await t.test(feed.source, async () => {
      resetBoardCache();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const body = feed.body(urlOf(input));
        const textBody = typeof body === "string" ? body : JSON.stringify(body);
        return { ok: true, status: 200, url: urlOf(input), text: async () => textBody } as Response;
      }) as typeof fetch;
      const result = await expandBoards({
        boards: [{ source: feed.source, token: feed.token }],
        freshness_hours: 24 * 365 * 20,
        include_undated: true,
        defer_salary: true,
      });
      assert.equal(result.meta.boards[0]?.reachable, true, `${feed.source}: the board is still readable`);
      assert.deepEqual(
        result.jobs.map((j) => j.title),
        ["QA Engineer"],
        `${feed.source}: the valid posting survives its malformed neighbours`,
      );
    });
  }
});

test("a JobDiva board token carries both the portal host and its account", () => {
  assert.deepEqual(
    boardFromUrl("https://www1.jobdiva.com/candidates/myjobs/openjob_outside.jsp?a=abc123&from=COMP&id=32912683"),
    { source: "jobdiva", token: "www1:abc123" },
  );
  assert.deepEqual(boardFromUrl("https://www2.jobdiva.com/portal/?a=xyz789"), {
    source: "jobdiva",
    token: "www2:xyz789",
  });
  // Without the account there is no board to read.
  assert.equal(boardFromUrl("https://www1.jobdiva.com/candidates/myjobs/openjob_outside.jsp?id=1"), null);
});

test("Zoho Recruit board tokens come from the subdomain", () => {
  assert.deepEqual(boardFromUrl("https://embracesoftwareinc.zohorecruit.com/jobs/Careers"), {
    source: "zoho",
    token: "embracesoftwareinc",
  });
  assert.deepEqual(
    boardFromUrl(
      "https://embracesoftwareinc.zohorecruit.com/jobs/careers/720166000044120234/Senior-QA-Automation-Engineer",
    ),
    { source: "zoho", token: "embracesoftwareinc" },
  );
  assert.equal(boardFromUrl("https://www.zohorecruit.com/"), null);
});

test("Zoho Careers list JSON and Date_Opened parsers", () => {
  const listHtml = `value="[{&#34;Client_Name&#34;:&#34;Tech&#34;,&#34;Posting_Title&#34;:&#34;Senior QA Automation Engineer&#34;,&#34;id&#34;:&#34;720166000044120234&#34;,&#34;Publish&#34;:true,&#34;Remote_Job&#34;:true,&#34;City&#34;:&#34;&#34;,&#34;Country&#34;:&#34;&#34;}]" id="jobs"`;
  assert.equal(parseZohoJobsList(listHtml).length, 1);
  assert.equal(parseZohoJobsList(listHtml)[0].id, "720166000044120234");
  assert.equal(
    parseZohoCompanyName(`&#34;company_name&#34;:&#34;Embrace Software Inc.&#34;`, "embracesoftwareinc"),
    "Embrace Software Inc.",
  );
  assert.equal(
    parseZohoDateOpened(`Date_Opened\\x22:\\x222026\\-08\\-25\\x22,\\x22Keep_on_Career_Site`),
    "2026-08-25T00:00:00.000Z",
  );
  assert.equal(parseZohoDateOpened(`"Date_Opened":"2026-08-25"`), "2026-08-25T00:00:00.000Z");
});

test("expand_boards reads Embrace Zoho portal and dates the Senior QA role", async () => {
  stubEmbraceZoho();
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "embracesoftwareinc" }],
    roles: ["Senior QA Automation Engineer", "QA Automation Engineer"],
    freshness_hours: 24 * 14,
    defer_salary: true,
    limit: 20,
  });
  assert.ok(result.meta.boards[0]?.reachable, `warnings: ${result.warnings.join("; ")}`);
  assert.ok(
    (result.meta.boards[0]?.postings ?? 0) >= 20,
    `expected the Careers list (~23 roles), got postings=${result.meta.boards[0]?.postings}`,
  );
  const hit = result.jobs.find((j) => /senior qa automation/i.test(j.title));
  assert.ok(hit, `expected Senior QA among ${result.jobs.map((j) => j.title).join(", ") || "(none)"}`);
  assert.equal(hit?.source, "zoho");
  assert.ok(hit?.posted_at, "Date_Opened should be attached from the detail page");
  assert.equal(hit?.posted_at, EMBRACE_DATE_OPENED);
  // Day-resolution ATS dates are medium everywhere (BambooHR, Workday day stamps, …).
  assert.equal(hit?.freshness_confidence, "medium");
  assert.match(hit?.apply_url ?? "", /720166000044120234/);
});

test("expand_boards returns the full Zoho Careers list when undated roles are kept", async () => {
  stubEmbraceZoho();
  const result = await expandBoards({
    urls: ["https://embracesoftwareinc.zohorecruit.com/jobs/careers/720166000044120234/Senior-QA-Automation-Engineer"],
    // No role filter: every open posting. Dates are skipped cost for this assertion —
    // include_undated keeps list rows that have not been detail-fetched yet.
    include_undated: true,
    freshness_hours: 24 * 365,
    defer_salary: true,
    widen_roles: false,
    limit: 100,
  });
  assert.ok(result.meta.boards[0]?.reachable);
  assert.ok(result.jobs.length >= 20, `expected full portal list, got ${result.jobs.length}`);
  assert.ok(result.jobs.some((j) => /senior qa automation/i.test(j.title)));
});

test("an unknown Zoho subdomain is unreachable, not a throw", async () => {
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requested.push(urlOf(input));
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "this-zoho-portal-does-not-exist-zzzx" }],
    roles: ["QA Engineer"],
    freshness_hours: 24,
    defer_salary: true,
  });
  assert.equal(result.jobs.length, 0);
  assert.deepEqual(requested, ["https://this-zoho-portal-does-not-exist-zzzx.zohorecruit.com/jobs/Careers"]);
  const board = result.meta.boards[0];
  assert.ok(
    board && (board.reachable === false || board.postings === 0),
    `expected unreachable or empty portal, got ${JSON.stringify(board)}`,
  );
});

test("JobDiva locations are turned back around", () => {
  assert.equal(jobDivaLocation("TX - San Antonio"), "San Antonio, TX");
  assert.equal(jobDivaLocation("Toronto, ON"), "Toronto, ON");
  assert.equal(jobDivaLocation(""), "");
});

test("onsiteflexibility is a share of flexibility, not of attendance", () => {
  // Every posting at 100 on a real 200-job board said "Remote"; those at 0
  // named an office and never mentioned remote work.
  assert.equal(jobDivaRemote("100"), true);
  assert.equal(jobDivaRemote("50"), true, "hybrid counts as remote here, as it does for every other platform");
  assert.equal(jobDivaRemote("0"), false);
  assert.equal(jobDivaRemote(""), false);
});

test("JobDiva pay reads a rate pair, and an empty rate is not free work", () => {
  assert.equal(jobDivaPay("44.00", "48.00", "Hour"), "$44.00 - $48.00 per Hour");
  assert.equal(jobDivaPay("101.00", "101.00", "Hour"), "$101.00 per Hour");
  // The fields are present and zeroed on postings that state no rate.
  assert.equal(jobDivaPay("0", "0", "Hour"), null);
  assert.equal(jobDivaPay("", "", ""), null);
});

test("a JobDiva posting is dated to the minute and named by its agency", async () => {
  const xml = `<outertag><jobs><job>
    <jobdivaid>29146748</jobdivaid>
    <title><![CDATA[DevOps Engineer]]></title>
    <location>TX - San Antonio</location>
    <issuedate>2026-08-25 16:26:00</issuedate>
    <division><![CDATA[Artech LLC]]></division>
    <ratemin>44.00</ratemin><ratemax>48.00</ratemax><rateper>Hour</rateper>
    <onsiteflexibility>0</onsiteflexibility>
    <portal_url><![CDATA[https://www1.jobdiva.com/candidates/myjobs/openjob_outside.jsp?a=abc&id=29146748]]></portal_url>
    <p>Applicants must be able to work directly for Artech on W2.</p>
  </job></jobs></outertag>`;
  globalThis.fetch = (async () => ({ ok: true, status: 200, text: async () => xml }) as Response) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "jobdiva", token: "www1:abc" }],
    freshness_hours: 24 * 365 * 20,
    include_undated: true,
  });
  const job = result.jobs.find((j) => j.title === "DevOps Engineer");
  assert.ok(job, "the posting should survive the board expansion");
  assert.equal(job!.posted_at, "2026-08-25T16:26:00.000Z");
  assert.equal(job!.location, "San Antonio, TX");
  // The agency is the only employer a staffing posting ever names.
  assert.equal(job!.company, "Artech LLC");
  assert.equal(job!.salary, "$44.00 - $48.00 per Hour");
});

test("HTML entities are decoded, not left in the text", () => {
  // Stripping tags is not decoding: an escaped feed leaves "&amp;" behind once
  // the tags are gone, and the title reaches the report as
  // "Java &amp; AWS Full Stack Developer".
  assert.equal(decodeEntities("Java &amp; AWS Full Stack Developer"), "Java & AWS Full Stack Developer");
  assert.equal(decodeEntities("Sales &quot;Lead&quot;"), 'Sales "Lead"');
  assert.equal(decodeEntities("Client&#39;s industry"), "Client's industry");
  assert.equal(decodeEntities("R&amp;D&nbsp;Engineer"), "R&D Engineer");
  // Ampersand is decoded last, so an escaped entity does not become a tag.
  assert.equal(decodeEntities("&amp;lt;script&amp;gt;"), "&lt;script&gt;");
  assert.equal(decodeEntities("nothing to do"), "nothing to do");
});

test("a body that fails mid-read is retried, not reported as an unreadable board", async () => {
  // httpFetch retries the request, but the body is read afterwards — so a
  // connection dropped mid-body threw outside every retry. JobDiva's 916KB
  // feed hit this about one read in six, each time reported as a board that
  // could not be read.
  let attempt = 0;
  globalThis.fetch = (async () => {
    attempt++;
    if (attempt === 1) {
      return {
        ok: true,
        status: 200,
        text: async () => {
          throw new TypeError("terminated");
        },
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          offers: [
            {
              title: "Data Engineer",
              published_at: "2026-08-20 08:00:00 UTC",
              location: "Remote",
              remote: true,
              careers_url: "https://x.recruitee.com/o/data-engineer",
            },
          ],
        }),
    } as Response;
  }) as typeof fetch;

  const result = await expandBoards({ boards: [{ source: "recruitee", token: "x" }], freshness_hours: 24 * 365 * 20 });
  assert.equal(attempt >= 2, true, "the failed body read should have been retried");
  assert.equal(result.jobs.length, 1, "the board is readable and should not be reported as a gap");
  assert.equal(result.jobs[0].title, "Data Engineer");
});

test("a day-resolution Zoho date one day ahead of UTC is kept, not read as a broken feed", async () => {
  // Date_Opened is a calendar day in the employer's timezone, materialized at
  // 00:00Z. A recruiter east of UTC posting on their morning stamps a day UTC
  // has not reached yet; the generic "ahead of now = broken feed" guard used to
  // discard that posting exactly when it was freshest.
  // Pinned clock: 12:00Z, with the board stating the next calendar day — 12h
  // ahead of "now", far past the one hour of slack a real feed gets.
  const realNow = Date.now;
  const pinned = Date.parse("2026-08-25T12:00:00Z");
  Date.now = () => pinned;
  const tomorrow = "2026-08-26";
  const jobs = [{ Client_Name: "Tech", Posting_Title: "QA Engineer", id: "77", Publish: true, Remote_Job: true }];
  const careers = `<input type="hidden" value="${JSON.stringify(jobs).replace(/"/g, "&#34;")}" id="jobs">`;

  globalThis.fetch = (async (url: string) =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => (String(url).includes("/jobs/careers/") ? `Date_Opened\\x22:\\x22${tomorrow}\\x22` : careers),
    }) as unknown as Response) as unknown as typeof fetch;

  let result;
  try {
    result = await expandBoards({
      boards: [{ source: "zoho", token: "skewahead" }],
      roles: ["QA Engineer"],
      freshness_hours: 24,
      defer_salary: true,
      widen_roles: false,
    });
  } finally {
    Date.now = realNow;
  }

  const job = result.jobs.find((j) => j.title === "QA Engineer");
  assert.ok(job, `expected the future-dated posting to survive: ${result.warnings.join("; ")}`);
  assert.equal(job!.freshness_confidence, "medium");
  // Reported, though, as no later than now — "posted in 12 hours" helps nobody.
  assert.equal(job!.posted_at, new Date(pinned).toISOString().slice(0, 10));
});

// ---------------------------------------------------------------------------
// Board-root URLs. A search hit at a board's front page is a perfectly good
// pointer to the company — on the platforms that put the company in the
// hostname, the URL needs no path at all to name the board. Requiring a path
// segment threw those away.
// ---------------------------------------------------------------------------

test("a board root names its board on every platform that lives in the hostname", () => {
  const roots: Array<[string, { source: string; token: string }]> = [
    ["https://adbro.breezy.hr/", { source: "breezy", token: "adbro" }],
    ["https://acme.recruitee.com/", { source: "recruitee", token: "acme" }],
    ["https://acme.teamtailor.com", { source: "teamtailor", token: "acme" }],
    ["https://acme.bamboohr.com/", { source: "bamboohr", token: "acme" }],
    ["https://acme.zohorecruit.com/", { source: "zoho", token: "acme" }],
    ["https://acme.pinpointhq.com/", { source: "pinpoint", token: "acme" }],
    ["https://acme.applicantpro.com/", { source: "applicantpro", token: "acme" }],
    ["https://acme.hire.trakstar.com/", { source: "trakstar", token: "acme" }],
    ["https://acme.recruiterbox.com/", { source: "trakstar", token: "acme" }],
    ["https://acme.workable.com/", { source: "workable", token: "acme" }],
    ["https://acme.applytojob.com/", { source: "jazzhr", token: "acme" }],
    ["https://acme.isolvedhire.com/", { source: "isolved", token: "acme" }],
    ["https://acme.jobs.personio.de/", { source: "personio", token: "acme" }],
    ["https://acme.fa.oraclecloud.com/", { source: "oracle", token: "acme.fa.oraclecloud.com:CX_1" }],
  ];
  for (const [url, expected] of roots) {
    assert.deepEqual(boardFromUrl(url), expected, url);
  }
});

test("a platform's own front page is not a board", () => {
  // The reason the path guard was there. Without the leading dot these hosts
  // read as boards named after the vendor: `breezy.hr` would become the board
  // "breezy.hr", and every one of its marketing pages a posting.
  for (const url of [
    "https://breezy.hr/",
    "https://www.breezy.hr/pricing",
    "https://recruitee.com/",
    "https://www.teamtailor.com/",
    "https://bamboohr.com/",
    "https://www.bamboohr.com/features",
    "https://zohorecruit.com/",
    "https://applytojob.com/",
    "https://isolvedhire.com/",
    "https://jobs.personio.de/",
    "https://oraclecloud.com/",
    "https://pinpointhq.com/",
    "https://applicantpro.com/",
    "https://recruiterbox.com/",
    "https://workable.com/",
    "https://apply.workable.com/",
    "https://app.breezy.hr/",
    "https://support.recruitee.com/",
  ]) {
    assert.equal(boardFromUrl(url), null, url);
  }
});

test("a locale or routing segment before the company is not the company", () => {
  const cases: Array<[string, { source: string; token: string }]> = [
    ["https://ats.rippling.com/en-GB/acme/jobs", { source: "rippling", token: "acme" }],
    ["https://ats.rippling.com/en-US/acme/jobs/123", { source: "rippling", token: "acme" }],
    ["https://ats.rippling.com/fr/acme/jobs", { source: "rippling", token: "acme" }],
    ["https://jobs.jobvite.com/careers/acme", { source: "jobvite", token: "acme" }],
    ["https://jobs.jobvite.com/careers/acme/job/o123", { source: "jobvite", token: "acme" }],
    [
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/7a3c",
      { source: "smartrecruiters", token: "Acme" },
    ],
  ];
  for (const [url, expected] of cases) assert.deepEqual(boardFromUrl(url), expected, url);
  for (const url of [
    "https://ats.rippling.com/aa",
    "https://ats.rippling.com/aa/jobs",
    "https://ats.rippling.com/aa/jobs/123",
  ]) {
    assert.deepEqual(boardFromUrl(url), { source: "rippling", token: "aa" }, url);
  }
  assert.equal(boardFromUrl("https://jobs.jobvite.com/careers"), null);
  assert.equal(boardFromUrl("https://ats.rippling.com/en-GB"), null);
  assert.equal(boardFromUrl("https://ats.rippling.com/en-GB/jobs"), null);
});

test("a placeholder in a link is not a company", () => {
  for (const url of [
    "https://job-boards.greenhouse.io/{slug}",
    "https://boards.greenhouse.io/%7Bslug%7D",
    "https://jobs.ashbyhq.com/{company}/abc",
    "https://jobs.lever.co/...",
    "https://jobs.lever.co/%E2%80%A6",
    "https://jobs.lever.co/<company>",
    "https://{company}.bamboohr.com/careers",
  ]) {
    assert.equal(boardFromUrl(url), null, url);
  }
});

test("a path-token platform still needs its path", () => {
  // Greenhouse, Lever, Ashby, SmartRecruiters and Rippling put the company in
  // the path, so their bare hosts name nothing.
  for (const url of [
    "https://boards.greenhouse.io/",
    "https://job-boards.greenhouse.io/",
    "https://jobs.lever.co/",
    "https://jobs.ashbyhq.com/",
    "https://ashbyhq.com/",
    "https://jobs.smartrecruiters.com/",
    "https://ats.rippling.com/",
    "https://join.com/",
    "https://jobs.jobvite.com/",
    "https://jobs.gohire.io/",
    "https://careers.jobscore.com/",
    "https://acme.wd1.myworkdayjobs.com/",
    "https://recruiting2.ultipro.com/",
    "https://recruiting.paylocity.com/",
    "https://workforcenow.adp.com/",
    "https://j12345.jobdiva.com/",
  ]) {
    assert.equal(boardFromUrl(url), null, url);
  }
});

test("board roots and posting URLs read back as the same board", () => {
  // The point of the fix: a stale front-page hit and a deep posting link are
  // the same pointer, and expand_boards should not care which one it got.
  const pairs: Array<[string, string]> = [
    ["https://adbro.breezy.hr/", "https://adbro.breezy.hr/p/abc123-role"],
    ["https://acme.zohorecruit.com/", "https://acme.zohorecruit.com/jobs/Careers"],
    ["https://acme.bamboohr.com/", "https://acme.bamboohr.com/careers/42"],
    ["https://acme.recruitee.com/", "https://acme.recruitee.com/o/engineer"],
  ];
  for (const [root, posting] of pairs) {
    assert.deepEqual(boardFromUrl(root), boardFromUrl(posting), root);
  }
});

test("Workable's own aggregate job board is not a company board", () => {
  // jobs.workable.com/view/<code>/... is Workable's cross-company listing. Read
  // as a subdomain token it becomes the board "jobs", which expands to nothing
  // and reports an unreachable board — found by a live run, where a real search
  // hit turned into `token: "jobs"`.
  assert.equal(boardFromUrl("https://jobs.workable.com/view/abc123/remote-developer-at-acme"), null);
  assert.equal(boardFromUrl("https://jobs.workable.com/"), null);
  // The company's own host and the apply host still resolve.
  assert.deepEqual(boardFromUrl("https://acme.workable.com/"), { source: "workable", token: "acme" });
  assert.deepEqual(boardFromUrl("https://apply.workable.com/acme/j/123"), { source: "workable", token: "acme" });
});

// ---------------------------------------------------------------------------
// Zoho's regional data centres
// ---------------------------------------------------------------------------

test("a Zoho board on a regional data centre is a board", () => {
  // Zoho runs zohorecruit.in, .eu and .com.au alongside .com, and 1,605 of the
  // 4,250 catalogued Zoho boards live on one of them. Matching only .com made
  // 38% of them unreachable while their URLs sat in the catalog unused.
  assert.deepEqual(boardFromUrl("https://facctum.zohorecruit.in/jobs/Careers"), {
    source: "zoho",
    token: "facctum:in",
  });
  assert.deepEqual(boardFromUrl("https://iconic-heads.zohorecruit.eu/jobs/Careers"), {
    source: "zoho",
    token: "iconic-heads:eu",
  });
  assert.deepEqual(boardFromUrl("https://acme.zohorecruit.com.au/jobs/Careers"), {
    source: "zoho",
    token: "acme:com.au",
  });
});

test("a .com Zoho board keeps its bare token, so nothing already stored changes", () => {
  assert.deepEqual(boardFromUrl("https://numentica.zohorecruit.com/jobs/Careers"), {
    source: "zoho",
    token: "numentica",
  });
  assert.deepEqual(boardFromUrl("https://numentica.zohorecruit.com/"), { source: "zoho", token: "numentica" });
});

test("a Zoho region that does not exist is not invented", () => {
  assert.equal(boardFromUrl("https://acme.zohorecruit.xyz/jobs/Careers"), null);
  assert.equal(boardFromUrl("https://zohorecruit.in/"), null, "the vendor's own regional host names no company");
});

test("a regional token rebuilds the host it came from", () => {
  for (const url of [
    "https://facctum.zohorecruit.in/jobs/Careers",
    "https://iconic-heads.zohorecruit.eu/jobs/Careers",
    "https://acme.zohorecruit.com.au/jobs/Careers",
    "https://numentica.zohorecruit.com/jobs/Careers",
  ]) {
    const ref = boardFromUrl(url)!;
    assert.equal(zohoHost(ref.token), new URL(url).hostname, url);
  }
});

// ---------------------------------------------------------------------------
// Second homes: platforms that serve boards from more than one domain
// ---------------------------------------------------------------------------

test("Personio serves boards from .com as well as .de", () => {
  // 2,082 catalogued Personio boards publish a jobs.personio.com URL, and
  // matching only .de left every one of them unaddressable.
  assert.deepEqual(boardFromUrl("https://additiv.jobs.personio.com"), { source: "personio", token: "additiv" });
  assert.deepEqual(boardFromUrl("https://additiv.jobs.personio.de/"), { source: "personio", token: "additiv" });
  assert.equal(boardFromUrl("https://jobs.personio.com/"), null, "the vendor's own host names no company");
});

test("UKG's newer host serves the same UltiPro boards", () => {
  // 587 boards publish rec.pro.ukg.net URLs after UKG's rebrand.
  assert.deepEqual(
    boardFromUrl("https://additionfin.rec.pro.ukg.net/ADD1500ADDF/JobBoard/6bd3d301-045d-403b-a42f-c23b64fa8249"),
    { source: "ultipro", token: "ADD1500ADDF/6bd3d301-045d-403b-a42f-c23b64fa8249" },
  );
});

test("ADP's myjobs host is an ADP board", () => {
  // 555 boards publish myjobs.adp.com URLs, where the account is a path
  // segment rather than the cid query parameter workforcenow uses.
  assert.deepEqual(boardFromUrl("https://myjobs.adp.com/academybankcareers"), {
    source: "adp",
    token: "academybankcareers",
  });
  assert.deepEqual(boardFromUrl("https://myjobs.adp.com/academybankcareers/jobs/123"), {
    source: "adp",
    token: "academybankcareers",
  });
  assert.equal(boardFromUrl("https://myjobs.adp.com/"), null);
});

test("a Workday site may itself be called jobs", () => {
  // The site segment is found by skipping anything starting with "job", which
  // silently skipped 44 boards whose site is literally named "jobs".
  assert.deepEqual(boardFromUrl("https://aims.wd1.myworkdayjobs.com/jobs"), {
    source: "workday",
    token: "aims.wd1/jobs",
  });
  assert.deepEqual(boardFromUrl("https://aims.wd1.myworkdayjobs.com/en-US/jobs/job/Remote/Engineer_R1"), {
    source: "workday",
    token: "aims.wd1/jobs",
  });
});

test("a Workday URL's leading locale, API path and crawled files are never read as its site", () => {
  const site = (url: string) => boardFromUrl(url)?.token ?? null;
  // Lowercase and bare locales were read as the site: 3m.wd1/en, repsol.wd3/es, asmglobal.wd1/en-us.
  assert.equal(site("https://3m.wd1.myworkdayjobs.com/en/Search"), "3m.wd1/Search");
  assert.equal(site("https://aes.wd1.myworkdayjobs.com/es/AES_MCAC/jobs"), "aes.wd1/AES_MCAC");
  assert.equal(site("https://asmglobal.wd1.myworkdayjobs.com/en-us/careers/job/manager_r1"), "asmglobal.wd1/careers");
  assert.equal(site("https://wmg.wd1.myworkdayjobs.com/de-de/WMGGERMANY"), "wmg.wd1/WMGGERMANY");
  // A two-letter site standing alone is a real board, such as the NZ Automobile Association's.
  assert.equal(site("https://aa.wd105.myworkdayjobs.com/aa"), "aa.wd105/aa");
  assert.equal(site("https://careoregon.wd12.myworkdayjobs.com/co/job/Portland/Nurse_R1"), "careoregon.wd12/co");
  assert.equal(
    site("https://greystar.wd1.myworkdayjobs.com/wday/cxs/greystar/External/job/SC/Tech_R1"),
    "greystar.wd1/External",
  );
  assert.equal(site("https://acme.wd1.myworkdayjobs.com/wday/cxs/acme"), null);
  // Common Crawl records robots.txt and llms.txt fetches, and search results truncate paths to "...".
  assert.equal(site("https://randstad.wd5.myworkdayjobs.com/robots.txt"), null);
  assert.equal(site("https://acme.wd1.myworkdayjobs.com/llms.txt"), null);
  assert.equal(site("https://asu.wd1.myworkdayjobs.com/.../Research-Technician"), null);
});

test("a platform's own pages are not company boards", () => {
  // These turn up wherever links are read from text: Hacker News comments
  // yielded jobs.ashbyhq.com/blog and /careers, which are Ashby writing about
  // itself. A board named "blog" answers nothing and costs a request on every
  // sweep for ever.
  for (const url of [
    "https://jobs.ashbyhq.com/blog",
    "https://jobs.ashbyhq.com/careers",
    "https://job-boards.greenhouse.io/privacy",
    "https://jobs.lever.co/login",
    "https://jobs.smartrecruiters.com/search",
    "https://jobs.ashbyhq.com/api/non-user-graphql",
  ]) {
    assert.equal(boardFromUrl(url), null, url);
  }
});

test("Ashby's API URL names the board after /job-board/, not the API", () => {
  // jobseek lists eleven boards this way; each became ashby:posting-api, which Ashby answers with a 404.
  assert.deepEqual(boardFromUrl("https://api.ashbyhq.com/posting-api/job-board/apollo-graphql"), {
    source: "ashby",
    token: "apollo-graphql",
  });
  assert.deepEqual(boardFromUrl("https://api.ashbyhq.com/posting-api/job-board/engflow?includeCompensation=true"), {
    source: "ashby",
    token: "engflow",
  });
  assert.equal(boardFromUrl("https://api.ashbyhq.com/posting-api/job-board/"), null);
  assert.equal(boardFromUrl("https://api.ashbyhq.com/other-endpoint"), null);
  // The gate reads a row back through its board page, so this drops the shipped ashby:posting-api row.
  assert.equal(boardFromUrl("https://jobs.ashbyhq.com/posting-api"), null);
});

test("a company whose name happens to be an ordinary word is still a board", () => {
  // The reserved list has to be short, or it starts eating real companies.
  assert.deepEqual(boardFromUrl("https://jobs.ashbyhq.com/notion"), { source: "ashby", token: "notion" });
  assert.deepEqual(boardFromUrl("https://jobs.lever.co/discord"), { source: "lever", token: "discord" });
  assert.deepEqual(boardFromUrl("https://job-boards.greenhouse.io/careerbuilder"), {
    source: "greenhouse",
    token: "careerbuilder",
  });
});

test("a board the deadline cut off is retried later, not blacklisted for the session", async () => {
  // The dangerous half of aborting a read. `rememberUnreachable` is sticky for
  // the process — "a board that just refused will refuse again, at full
  // timeout" — so recording our own deadline there would blacklist a perfectly
  // good board because one sweep ran out of time, and every later run would
  // skip it without ever trying.
  const realFetch = globalThis.fetch;
  // The board cache lives for the process, so a token another test has already
  // touched would answer from memory and prove nothing.
  const token = `deadline-victim-${Date.now()}`;
  try {
    let attempts = 0;
    globalThis.fetch = (async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        attempts++;
        init.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
      })) as unknown as typeof fetch;

    const cut = await withDeadline(150, () =>
      expandBoards({ boards: [{ source: "ashby", token }], freshness_hours: 24 * 365, max_age_ms: 60_000 }),
    );
    assert.equal(attempts, 1, "the first pass must actually reach the network to be cut off");
    assert.deepEqual(cut.jobs, []);

    let calls = 0;
    const board = {
      jobs: [
        {
          title: "QA Engineer",
          jobUrl: `https://jobs.ashbyhq.com/${token}/1`,
          publishedAt: "2026-08-26T00:00:00.000Z",
          location: "Remote",
          isRemote: true,
          isListed: true,
        },
      ],
    };
    globalThis.fetch = (async () => {
      calls++;
      return {
        ok: true,
        status: 200,
        json: async () => board,
        text: async () => JSON.stringify(board),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const retried = await expandBoards({
      boards: [{ source: "ashby", token }],
      freshness_hours: 24 * 365 * 20,
      max_age_ms: 60_000,
    });
    assert.equal(calls > 0, true, "the board must be attempted again, not served from an unreachable memory");
    assert.equal(retried.jobs.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/**
 * `-jobgether` has been on Lever's search clause since the beginning, but that
 * guard sits in the one layer that cannot enforce it: negative operators are
 * commonly ignored by search engines, and expand_boards does not go through a
 * search engine at all — it reads the board directly, where no query clause
 * applies. So the largest board on Lever, an aggregator re-posting other
 * employers' jobs, walked straight in and supplied about a third of two
 * separate role searches in the 2026-08-26 validation run.
 */
test("expand_boards skips boards whose postings are not distinct openings, and says which", async () => {
  const result = await expandBoards({
    urls: ["https://jobs.lever.co/jobgether/98ba6e6a-e1d3-4ded-9ce5-e5779e7f6270"],
    roles: ["Software Engineer"],
    freshness_hours: 744,
  });

  assert.equal(result.jobs.length, 0, "an aggregator board must contribute no postings");
  assert.equal(
    result.meta.boards.some((b) => b.token === "jobgether"),
    false,
    "the aggregator board must not be expanded at all",
  );
  assert.ok(
    result.warnings.some((w) => w.includes("lever:jobgether") && w.includes("re-posted")),
    `the skip must be named with its reason, not silent — got ${JSON.stringify(result.warnings)}`,
  );
});

/** Case in the token must not be a way around the list. */
test("board exclusion is not defeated by token casing, and states a reason", () => {
  assert.equal(isExcludedBoard("lever", "JobGether"), true);
  assert.equal(isExcludedBoard("lever", "jobgether"), true);
  // A real employer on the same platform is untouched.
  assert.equal(isExcludedBoard("lever", "corbalt"), false);

  // The two exclusions are here for different reasons, and each must say which:
  // one re-posts other employers' jobs, the other multiplies two openings
  // across a list of cities. Collapsing them would lose why either is listed.
  assert.match(excludedBoardReason("lever", "jobgether")!, /^re-posted:/);
  assert.match(excludedBoardReason("lever", "bluelightconsulting")!, /^duplicated:/);
});

/**
 * A short answer must not look like a complete one. `limit` caps at 200 and
 * there is no offset, so a board with more matches than the cap cannot be read
 * in full — and for the whole 2026-08-26 validation run nothing said so. One
 * call returned 200 of 660 matches; the 30% shortfall surfaced only because the
 * same boards were re-read in smaller batches and 123 more jobs appeared.
 */
test("expand_boards says so when it returns fewer jobs than matched", async () => {
  const board = { source: "greenhouse" as const, token: "truncation-fixture" };
  const postings = Array.from({ length: 5 }, (_, i) => ({
    title: `QA Engineer ${i}`,
    company: "Truncation Fixture",
    location: "Remote",
    posted_at: new Date().toISOString(),
    apply_url: `https://job-boards.greenhouse.io/truncation-fixture/jobs/${i}`,
    snippet: "",
  }));
  rememberPostings(`${board.source}:${board.token}`, postings);

  const result = await expandBoards({
    boards: [board],
    roles: ["QA Engineer"],
    freshness_hours: 744,
    limit: 2,
    max_age_ms: 60_000,
    defer_salary: true,
  });

  assert.equal(result.jobs.length, 2, "the cap is still honoured");
  assert.ok(result.meta.fresh > result.meta.returned, "fixture must actually overflow the cap");
  assert.ok(
    result.warnings.some((w) => w.includes("Truncated") && w.includes(String(result.meta.fresh))),
    `truncation must be stated with the real match count — got ${JSON.stringify(result.warnings)}`,
  );
});

/**
 * The point of this tool is every relevant posting, however long that takes.
 * A cap is not a safety rail — it is a silent wrong answer, and 200 was a hard
 * ceiling with no offset to page past, so a board with more matches simply lost
 * the remainder. `limit: 0` means no limit.
 */
test("limit 0 returns everything the boards matched", async () => {
  const board = { source: "greenhouse" as const, token: "nolimit-fixture" };
  const postings = Array.from({ length: 250 }, (_, i) => ({
    title: `QA Engineer ${i}`,
    company: "No Limit Fixture",
    location: "Remote",
    posted_at: new Date().toISOString(),
    apply_url: `https://job-boards.greenhouse.io/nolimit-fixture/jobs/${i}`,
    snippet: "",
  }));
  rememberPostings(`${board.source}:${board.token}`, postings);

  const capped = await expandBoards({
    boards: [board],
    roles: ["QA Engineer"],
    freshness_hours: 744,
    limit: 200,
    max_age_ms: 60_000,
    defer_salary: true,
  });
  assert.equal(capped.jobs.length, 200, "an explicit limit is still honoured");

  const all = await expandBoards({
    boards: [board],
    roles: ["QA Engineer"],
    freshness_hours: 744,
    limit: 0,
    max_age_ms: 60_000,
    defer_salary: true,
  });
  assert.equal(all.jobs.length, 250, "limit 0 must return every match, past the old 200 ceiling");
  assert.equal(
    all.warnings.some((w) => w.startsWith("Truncated")),
    false,
    "nothing was truncated, so nothing should say it was",
  );
});

/**
 * FINDING 19. A full-platform sweep tripped Workable's rate limit, and every
 * throttled board came back as "could not be read — the token may be wrong, or
 * the board may not be public". Both explanations were false: the tokens were
 * right, the boards were public, and the run had asked too fast. It then
 * reported 12.5% of the platform as though that were the platform.
 *
 * Three separate things have to hold, and the third is the one that bites on a
 * long sweep: a throttled board must not be *remembered* as unreachable, or one
 * burst of 429s blacklists a working platform for the rest of the session.
 */
test("a rate-limited board is reported as throttled, not as a bad token", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/limited")) return new Response("slow down", { status: 429 });
    if (url.includes("/gone")) return new Response("no", { status: 404 });
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    const result = await expandBoards({
      boards: [
        { source: "ashby", token: "limited" },
        { source: "ashby", token: "gone" },
      ],
      freshness_hours: 24,
      defer_salary: true,
    });

    const throttled = result.warnings.find((w) => w.includes("rate-limited"));
    const unreadable = result.warnings.find((w) => w.includes("could not be read"));

    assert.ok(throttled, "a 429 is called out in its own words");
    assert.match(throttled!, /ashby/, "the warning names the platform, since a throttle is per-host");
    assert.match(throttled!, /asked too fast/, "the warning says the fault is ours");

    // The 404 board is still reported the old way; only the 429 moved.
    assert.ok(unreadable?.includes("gone"), "a genuinely dead board is still named unreadable");
    assert.ok(
      !unreadable?.includes("limited"),
      "a throttled board must not be blamed on a wrong token or a private board",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("a throttled board is not remembered as unreachable for the rest of the session", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    // Throttled on the first sweep, healthy on the second.
    return calls <= 3
      ? new Response("slow down", { status: 429 })
      : new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    const board = { source: "ashby" as const, token: "recovers" };
    // max_age_ms is what makes the unreachable memory apply at all; without it
    // the second call re-fetches regardless and the test proves nothing.
    const opts = { boards: [board], freshness_hours: 24, defer_salary: true, max_age_ms: 60_000 };
    await expandBoards(opts);
    const second = await expandBoards(opts);
    assert.equal(
      second.meta.boards[0]?.reachable,
      true,
      "the board answers on the retry — a 429 must not poison the unreachable cache",
    );
  } finally {
    globalThis.fetch = original;
  }
});

/**
 * Most ATS customers embed their board in their own careers site rather than
 * linking out to it, so the URL search returns belongs to the company, not the
 * platform: avepoint.com/careers/job-detail?gh_jid=6250265. boardFromUrl reads
 * nothing from that host, so the board behind it — 301 postings in AvePoint's
 * case — was unreachable through expand_boards entirely.
 *
 * The embed parameter names the platform and the host names the company, which
 * is enough to hand to the resolver that already probes tokens.
 */
test("a careers URL that embeds a board yields the company behind it", () => {
  assert.deepEqual(
    embeddedBoardCompanies(["https://www.avepoint.com/careers/job-detail?gh_jid=6250265"]),
    ["avepoint"],
    "the registrable label is the company, and www is not part of it",
  );
});

test("a careers subdomain names the company one label along", () => {
  // careers.roblox.com must give "roblox", never "careers" — which would be
  // probed as a token for every such employer and resolve to nothing.
  assert.deepEqual(embeddedBoardCompanies(["https://careers.roblox.com/jobs/8072244?gh_jid=8072244"]), ["roblox"]);
  assert.deepEqual(embeddedBoardCompanies(["https://jobs.example-co.com/x?ashby_jid=abc"]), ["example-co"]);
});

test("a URL that already addresses a board is left to boardFromUrl", () => {
  // Otherwise a Greenhouse URL would be resolved twice, once correctly and once
  // as a guess at the hostname.
  assert.deepEqual(embeddedBoardCompanies(["https://job-boards.greenhouse.io/federato/jobs/5400069008?gh_jid=1"]), []);
});

test("a URL with no embed parameter is not guessed at", () => {
  // The parameter is the whole signal. Without it this would turn every link a
  // search returned into a token probe.
  assert.deepEqual(embeddedBoardCompanies(["https://www.avepoint.com/careers/"]), []);
  assert.deepEqual(embeddedBoardCompanies(["https://example.com/about"]), []);
  assert.deepEqual(embeddedBoardCompanies(["not a url at all"]), [], "and a bad URL is skipped, not thrown");
});

test("each embedded company is offered once, however many postings pointed at it", () => {
  // A search commonly returns several postings from the same careers site.
  assert.deepEqual(
    embeddedBoardCompanies([
      "https://www.avepoint.com/careers/job-detail?gh_jid=1",
      "https://www.avepoint.com/careers/job-detail?gh_jid=2",
      "https://avepoint.com/careers/job-detail?gh_jid=3",
    ]),
    ["avepoint"],
  );
});

// ---------------------------------------------------------------------------
// Searching by skill rather than by job title.
//
// A skill is not a title. Someone searching "playwright" wants the QA
// automation role and the frontend engineer role that uses it, and neither has
// the word in its title — so matching a skill against titles alone finds
// nothing at all. Measured before this existed: roles:["Playwright"] over a
// real board returned 0.
// ---------------------------------------------------------------------------

test("plainText unwraps the escaped HTML a board description arrives as", () => {
  assert.equal(
    plainText("&lt;p&gt;We use &lt;b&gt;Playwright&lt;/b&gt;&nbsp;daily&lt;/p&gt;"),
    "We use Playwright daily",
  );
  assert.equal(plainText("<div>a</div><div>b</div>"), "a b", "tags become spaces, never nothing");
  assert.equal(plainText(""), "");
});

test("a skill in the description matches even when the title says nothing", () => {
  const job = { title: "Senior Frontend Engineer", text: "You will write tests in Playwright." };
  assert.equal(mentionsAny(job, ["Playwright"]), true);
  assert.equal(titleMatches(job.title, ["Playwright"]), false, "which is why titles alone cannot do this");
});

test("a skill in the title alone still matches, with no description at all", () => {
  assert.equal(mentionsAny({ title: "Playwright Automation Engineer" }, ["playwright"]), true);
});

test("keyword matching respects word boundaries", () => {
  const job = { title: "Engineer", text: "A reactive, ongoing, scalable platform." };
  assert.equal(mentionsAny(job, ["react"]), false, '"reactive" is not React');
  assert.equal(mentionsAny(job, ["go"]), false, '"ongoing" is not Go');
  assert.equal(mentionsAny({ title: "x", text: "We use React 19." }, ["react"]), true);
});

test("punctuated technology names survive the boundary rule", () => {
  // The naive \b would split c++ and c# at the punctuation and match any "c".
  const job = { title: "x", text: "Stack: C++, C#, Node.js and .NET." };
  assert.equal(mentionsAny(job, ["c++"]), true);
  assert.equal(mentionsAny(job, ["c#"]), true);
  assert.equal(mentionsAny(job, ["node.js"]), true);
  assert.equal(mentionsAny({ title: "x", text: "We write in Cobol" }, ["c++"]), false);
});

test("a multi-word skill is matched as a phrase, not as loose words", () => {
  assert.equal(mentionsAny({ title: "x", text: "Owns test automation end to end." }, ["test automation"]), true);
  assert.equal(
    mentionsAny({ title: "x", text: "Automation of the test lab" }, ["test automation"]),
    false,
    "the words in the wrong order are a different thing",
  );
});

test("no terms matches nothing, rather than everything", () => {
  // The empty-filter case must not become a wildcard: expandBoards asks this
  // question per posting, and a true here would return every job on the board.
  assert.equal(mentionsAny({ title: "Engineer", text: "anything" }, []), false);
  assert.equal(mentionsAny({ title: "Engineer", text: "anything" }, ["  "]), false);
});

test("roles and keywords are a union: either one is enough to keep a posting", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    // content=true is what the keyword path must ask for.
    assert.match(url, /content=true/, "description text is requested when keywords are given");
    return new Response(
      JSON.stringify({
        jobs: [
          {
            title: "QA Engineer",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            first_published: new Date().toISOString(),
            content: "Manual testing only.",
          },
          {
            title: "Staff Frontend Engineer",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/2",
            first_published: new Date().toISOString(),
            content: "&lt;p&gt;You will use Playwright.&lt;/p&gt;",
          },
          {
            title: "Office Manager",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/3",
            first_published: new Date().toISOString(),
            content: "No engineering here.",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const r = await expandBoards({
      boards: [{ source: "greenhouse", token: "acme" }],
      roles: ["QA Engineer"],
      keywords: ["Playwright"],
      widen_roles: false,
      freshness_hours: 24,
      defer_salary: true,
    });
    const titles = r.jobs.map((j) => j.title).sort();
    assert.deepEqual(
      titles,
      ["QA Engineer", "Staff Frontend Engineer"],
      "the role match and the skill match are both kept, and the unrelated posting is not",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("Lever and Ashby match on description text without a second request", async () => {
  // Both hand over the whole posting in the list call, so keyword search there
  // costs nothing extra — Lever's text was already being fetched and discarded
  // after 300 characters.
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls++;
    const url = urlOf(input);
    const now = new Date().toISOString();
    if (url.includes("api.lever.co")) {
      return new Response(
        JSON.stringify([
          {
            text: "Staff Frontend Engineer",
            createdAt: Date.now(),
            hostedUrl: "https://jobs.lever.co/acme/1",
            descriptionPlain: "Ship the web app.",
            // The stack is named in `lists`, not in the prose, which is why it is folded in.
            lists: [{ text: "Requirements", content: "Experience with Playwright" }],
          },
          {
            text: "Office Manager",
            createdAt: Date.now(),
            hostedUrl: "https://jobs.lever.co/acme/2",
            descriptionPlain: "Run the office.",
          },
        ]),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobs: [
          {
            title: "Software Test Engineer",
            publishedAt: now,
            isListed: true,
            jobUrl: "https://jobs.ashbyhq.com/acme/3",
            descriptionPlain: "You will use Playwright daily.",
          },
          {
            title: "Recruiter",
            publishedAt: now,
            isListed: true,
            jobUrl: "https://jobs.ashbyhq.com/acme/4",
            descriptionPlain: "Hire great people.",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const lever = await expandBoards({
      boards: [{ source: "lever", token: "acme" }],
      keywords: ["Playwright"],
      freshness_hours: 24,
      defer_salary: true,
    });
    assert.deepEqual(
      lever.jobs.map((j) => j.title),
      ["Staff Frontend Engineer"],
      "a skill named only in Lever's `lists` is still found",
    );

    const ashby = await expandBoards({
      boards: [{ source: "ashby", token: "acme" }],
      keywords: ["Playwright"],
      freshness_hours: 24,
      defer_salary: true,
    });
    assert.deepEqual(
      ashby.jobs.map((j) => j.title),
      ["Software Test Engineer"],
    );

    assert.equal(calls, 2, "one request per board — the text came with the listing");
  } finally {
    globalThis.fetch = original;
  }
});

test("a Workable search URL names the employer in its slug", () => {
  // jobs.workable.com is Workable's own search, not a board, and its URLs carry
  // neither the account nor anything boardFromUrl can read. Search returns this
  // form constantly: a whole platform came back as zero identifiable boards.
  assert.equal(workableSearchCompany("https://jobs.workable.com/view/bkp6q/remote-qa-engineer-in-peru-at-sur"), "sur");
  assert.equal(
    workableSearchCompany("https://jobs.workable.com/view/7PEj/remote-qa-engineer-(apm)-in-krak%C3%B3w-at-payabl."),
    "payabl",
    "a trailing stop is part of the branding, not the name",
  );
  // "-in-<place>-at-<company>": a place can contain "-at-", so the last one wins.
  assert.equal(workableSearchCompany("https://jobs.workable.com/view/x/qa-engineer-in-at-at-acme"), "acme");
});

test("only Workable's search host is read that way", () => {
  // apply.workable.com/<account> is a real board and boardFromUrl handles it;
  // reading a company out of the slug there would fight a correct answer.
  assert.equal(workableSearchCompany("https://apply.workable.com/acme/j/123/"), null);
  assert.equal(workableSearchCompany("https://jobs.workable.com/search"), null, "no slug, no company");
  assert.equal(workableSearchCompany("https://jobs.example.com/view/x/qa-at-acme"), null);
  assert.equal(workableSearchCompany("not a url"), null);
});

test("remote reads both ways: true keeps only remote, false keeps only on-site", async () => {
  // `remote: true` used to be the default and did nothing at all, so a caller
  // who wanted remote work had no way to ask and had to filter results
  // themselves — which the MCP schema did not say.
  const original = globalThis.fetch;
  const now = new Date().toISOString();
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        jobs: [
          {
            title: "QA Engineer",
            publishedAt: now,
            isListed: true,
            isRemote: true,
            location: "Remote - US",
            jobUrl: "https://jobs.ashbyhq.com/acme/1",
          },
          {
            title: "QA Engineer",
            publishedAt: now,
            isListed: true,
            isRemote: false,
            location: "Boston, MA",
            jobUrl: "https://jobs.ashbyhq.com/acme/2",
          },
        ],
      }),
      { status: 200 },
    )) as typeof fetch;

  try {
    const board = { source: "ashby" as const, token: "acme" };
    const opts = { boards: [board], freshness_hours: 24, defer_salary: true };

    const remoteOnly = await expandBoards({ ...opts, remote: true });
    assert.deepEqual(
      remoteOnly.jobs.map((j) => j.location),
      ["Remote - US"],
    );

    const onsiteOnly = await expandBoards({ ...opts, remote: false });
    assert.deepEqual(
      onsiteOnly.jobs.map((j) => j.location),
      ["Boston, MA"],
    );

    const both = await expandBoards(opts);
    assert.equal(both.jobs.length, 2, "omitting it keeps both");
  } finally {
    globalThis.fetch = original;
  }
});

/**
 * Role words are matched whole, not as substrings.
 *
 * Both cases below are real, from a 391-posting QA sweep on 2026-08-28. The old
 * `haystack.includes(word)` let short common words match inside longer ones, and
 * the result looks like a synonym-table problem rather than a matching one — so
 * anyone debugging it goes to the wrong file.
 */
test("a role word does not match inside another word", () => {
  // "qa" inside "Qatar" made a sales job a QA job.
  assert.equal(titleMatches("Sales Engineer - Qatar", ["QA Engineer"]), false);
  // "in" inside "Integration" matched "Software Engineer in Test".
  assert.equal(titleMatches("Software Test & Integration Engineer", ["Software Engineer in Test"]), false);
  assert.equal(titleMatches("Contest Coordinator", ["Test Engineer"]), false);
  assert.equal(titleMatches("Latest Engineer", ["Test Engineer"]), false);
});

test("the real titles still match, punctuation and plurals included", () => {
  // The boundary must not be so strict that it loses the job it is looking for.
  assert.equal(titleMatches("QA Engineer", ["QA Engineer"]), true);
  assert.equal(titleMatches("Senior QA Engineer, Platform", ["QA Engineer"]), true);
  assert.equal(titleMatches("QA/QC Engineer", ["QA Engineer"]), true, "punctuation is a boundary");
  assert.equal(titleMatches("SDET II", ["SDET"]), true);
  assert.equal(titleMatches("Software Engineers", ["Software Engineer"]), true, "a plural still matches");
  assert.equal(titleMatches("(Senior) Test Engineer", ["Test Engineer"]), true);
});

test("SmartRecruiters pay is read from the posting's own sections", async () => {
  // attachSalaries covered Ashby, Lever, UltiPro and Greenhouse. SmartRecruiters
  // was absent, so every one of its postings reported no pay however plainly it
  // stated one — four of nine misses in a 332-posting audit. The pay is usually
  // under "Additional Information" rather than in the description.
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/postings/") && url.includes("api.smartrecruiters.com/v1/companies")) {
      return new Response(
        JSON.stringify({
          jobAd: {
            sections: {
              jobDescription: { title: "Job Description", text: "<p>You will test things.</p>" },
              additionalInformation: {
                title: "Additional Information",
                text: "<p>Compensation Range - $80,000 - $200,000</p>",
              },
            },
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        content: [
          {
            // A realistic id: SmartRecruiters uses long ones, and the enricher will
            // not treat a short path number as a posting id.
            id: 744000146237776,
            name: "QA Engineer",
            releasedDate: new Date().toISOString(),
            location: { city: "San Jose", country: "us" },
            ref: "https://jobs.smartrecruiters.com/Acme/123456789",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const r = await expandBoards({
      boards: [{ source: "smartrecruiters", token: "Acme" }],
      freshness_hours: 24,
      defer_salary: false,
    });
    assert.equal(r.jobs.length, 1);
    assert.equal(r.jobs[0]!.salary, "$80,000 - $200,000", "read from Additional Information");
  } finally {
    globalThis.fetch = original;
  }
});

test("SmartRecruiters previews use job-description prose rather than section headings", async (t) => {
  const cases = [
    {
      name: "empty company description does not emit its heading",
      sections: {
        companyDescription: { title: "Company Description", text: "" },
        jobDescription: {
          title: "Job Description",
          text: "<p>Build automated tests for New York City's digital services.</p>",
        },
        additionalInformation: {
          title: "Additional Information",
          text: "<p>Salary range: $120,000 - $150,000 per year.</p>",
        },
      },
      expected: "Build automated tests for New York City's digital services.",
      salary: "$120,000 - $150,000 per year",
    },
    {
      name: "long company boilerplate does not hide the job description",
      sections: {
        companyDescription: {
          title: "Company Description",
          text: `<p>${"We build software for cities. ".repeat(30)}</p>`,
        },
        jobDescription: { title: "Job Description", text: "<p>Own our Playwright test suite.</p>" },
        additionalInformation: {
          title: "Additional Information",
          text: "<p>Salary range: $120,000 - $150,000 per year.</p>",
        },
      },
      expected: "Own our Playwright test suite.",
      salary: "$120,000 - $150,000 per year",
    },
    {
      name: "localized headings do not need an English stripping rule",
      sections: {
        companyDescription: { title: "Description de l'entreprise", text: "<p>Notre entreprise.</p>" },
        jobDescription: { title: "Description du poste", text: "<p>Automatisez les tests de notre plateforme.</p>" },
      },
      expected: "Automatisez les tests de notre plateforme.",
      salary: null,
    },
    {
      name: "a missing job-description section falls back to other section bodies",
      sections: {
        qualifications: { title: "Qualifications", text: "<p>Experience with Playwright.</p>" },
        additionalInformation: {
          title: "Additional Information",
          text: "<p>Salary range: $120,000 - $150,000 per year.</p>",
        },
      },
      expected: "Experience with Playwright. Salary range: $120,000 - $150,000 per year.",
      salary: "$120,000 - $150,000 per year",
    },
    {
      name: "blank section bodies do not become heading-only previews",
      sections: {
        companyDescription: { title: "Company Description", text: "" },
        jobDescription: { title: "Job Description", text: "<p> </p>" },
      },
      expected: "",
      salary: null,
    },
  ];
  for (const [index, fixture] of cases.entries()) {
    await t.test(fixture.name, async () => {
      const original = globalThis.fetch;
      const token = `SnippetPreview${index}`;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        if (urlOf(input).includes("/postings/")) {
          return new Response(JSON.stringify({ jobAd: { sections: fixture.sections } }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            content: [
              {
                id: 744000149000000 + index,
                name: "QA Engineer",
                releasedDate: new Date().toISOString(),
                location: { city: "Brooklyn", country: "us" },
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch;
      try {
        const result = await expandBoards({
          boards: [{ source: "smartrecruiters", token }],
          freshness_hours: 24,
          defer_salary: false,
        });
        assert.equal(result.jobs.length, 1);
        assert.equal(result.jobs[0]!.snippet, fixture.expected);
        assert.equal(result.jobs[0]!.salary, fixture.salary, "salary still comes from the full posting");
      } finally {
        globalThis.fetch = original;
      }
    });
  }
});

test("Lever pay is found when only the HTML fields are populated", async () => {
  // Pingwind's QA posting has descriptionPlain, descriptionBodyPlain and
  // additionalPlain all empty, while description and descriptionBody carry the
  // whole posting including "Salary Range $54k-$74K". leverText read only the
  // plain variants, so it saw an empty string and reported no pay.
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify([
        {
          text: "QA / Test Automation Engineer",
          createdAt: Date.now(),
          hostedUrl: "https://jobs.lever.co/acme/abc",
          descriptionPlain: "",
          descriptionBodyPlain: "",
          additionalPlain: "",
          description: "<div><h3>Salary Range</h3><p>$54k-$74K</p></div>",
          lists: [],
        },
      ]),
      { status: 200 },
    )) as typeof fetch;

  try {
    const r = await expandBoards({
      boards: [{ source: "lever", token: "acme" }],
      freshness_hours: 24,
      defer_salary: false,
    });
    assert.equal(r.jobs[0]?.salary, "$54k-$74K");
  } finally {
    globalThis.fetch = original;
  }
});

test("Lever's plain text still wins when it has content", async () => {
  // The HTML is a fallback, not a replacement: plain text is cleaner when the
  // board bothered to populate it.
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify([
        {
          text: "QA Engineer",
          createdAt: Date.now(),
          hostedUrl: "https://jobs.lever.co/acme/abc",
          descriptionPlain: "We pay $100,000 - $120,000 for this role.",
          description: "<p>ignored because the plain text is there</p>",
          lists: [],
        },
      ]),
      { status: 200 },
    )) as typeof fetch;

  try {
    const r = await expandBoards({
      boards: [{ source: "lever", token: "acme" }],
      freshness_hours: 24,
      defer_salary: false,
    });
    assert.equal(r.jobs[0]?.salary, "$100,000 - $120,000");
  } finally {
    globalThis.fetch = original;
  }
});

test("Greenhouse's EU host is a Greenhouse board", () => {
  // Unlisted, so every posting on it resolved to no board — and a posting whose
  // board cannot be named also loses its pay, because the salary lookup asks
  // that board for it.
  assert.deepEqual(boardFromUrl("https://job-boards.eu.greenhouse.io/acme/jobs/123"), {
    source: "greenhouse",
    token: "acme",
  });
  assert.deepEqual(boardFromUrl("https://boards.eu.greenhouse.io/acme"), { source: "greenhouse", token: "acme" });
});

test("plainText decodes the entities employers actually type", () => {
  // Esri writes its pay as "$79,664 &mdash; $133,120 USD". Left undecoded the
  // range falls apart and only the top figure is read, which reports the
  // ceiling of a band as if it were the salary.
  assert.equal(plainText("$79,664 &mdash; $133,120 USD"), "$79,664 — $133,120 USD");
  assert.equal(plainText("a &ndash; b"), "a — b");
  assert.equal(plainText("&lt;p&gt;kept&lt;/p&gt;"), "kept", "still unwraps escaped markup");
});

test("pay is found on a board fronted by the employer's own domain", async () => {
  // 42 of 332 postings in one report point at the employer's site rather than
  // the platform's — fglife.com/...?gh_jid=, esri.com/careers/...?gh_jid=. The
  // salary lookup derived both the board and the posting id from that URL and
  // got neither, so all of them reported no pay.
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("boards-api.greenhouse.io") && url.includes("/jobs/5214800007")) {
      return new Response(JSON.stringify({ content: "salary range is $79,664 &mdash; $133,120 USD" }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        jobs: [
          {
            title: "QA Engineer II",
            company_name: "Esri",
            absolute_url: "https://www.esri.com/careers/5214800007?gh_jid=5214800007",
            first_published: new Date().toISOString(),
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const r = await expandBoards({
      boards: [{ source: "greenhouse", token: "esri" }],
      freshness_hours: 24,
      defer_salary: false,
    });
    assert.equal(
      r.jobs[0]?.salary,
      "$79,664 — $133,120 USD",
      "the board we just read is the board to ask, whatever the apply URL says",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("Ashby pay arrives with the board, not one request per posting", async () => {
  // Ashby states pay in a `compensation` object, so reading the description
  // found nothing and the salary pass re-fetched this same board once per job.
  // A single query parameter on the request already being made returns it.
  let asked = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked = urlOf(input);
    return {
      status: 200,
      ok: true,
      url: asked,
      json: async () => ({
        jobs: [
          {
            title: "QA Engineer",
            location: "Remote",
            publishedAt: new Date().toISOString(),
            jobUrl: "https://jobs.ashbyhq.com/acme/1",
            isRemote: true,
            workplaceType: "Remote",
            descriptionPlain: "We are hiring.",
            compensation: { scrapeableCompensationSalarySummary: "$210K - $235K" },
          },
        ],
      }),
      text: async () => "",
    } as Response;
  }) as typeof fetch;

  // include_salary:false is what the catalog sweep passes: it means "make no
  // extra requests for pay", not "discard pay the board already handed over".
  const result = await expandBoards({
    boards: [{ source: "ashby", token: "acme" }],
    defer_salary: true,
    freshness_hours: 24 * 365,
  });
  assert.match(asked, /includeCompensation=true/);
  assert.equal(result.jobs[0]!.salary, "$210K - $235K");
  assert.equal(result.jobs[0]!.workplace, "remote");
});

test("explicit workplace classifications override conflicting remote flags before filtering", async () => {
  const original = globalThis.fetch;
  const cases = [
    { id: "hybrid", workplaceType: "Hybrid", isRemote: true, location: "Chicago", workplace: "hybrid", remote: false },
    { id: "onsite", workplaceType: "OnSite", isRemote: true, location: "Boston", workplace: "onsite", remote: false },
    { id: "remote", workplaceType: "Remote", isRemote: false, location: "Austin", workplace: "remote", remote: true },
    { id: "unknown", isRemote: true, location: "Denver", workplace: null, remote: true },
    { id: "unknown-local", isRemote: false, location: "Seattle", workplace: null, remote: false },
    { id: "text-hybrid", isRemote: true, location: "Hybrid Remote - New York", workplace: "hybrid", remote: false },
    { id: "optional", isRemote: true, location: "Chicago (optional onsite attendance)", workplace: null, remote: true },
    {
      id: "onboarding",
      isRemote: true,
      location: "Remote with in-person onboarding",
      workplace: "remote",
      remote: true,
    },
    {
      id: "text-onsite",
      isRemote: true,
      location: "On-site - Remote equipment lab",
      workplace: "onsite",
      remote: false,
    },
  ];
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        jobs: cases.map((fixture) => ({
          ...fixture,
          title: `QA Engineer ${fixture.id}`,
          publishedAt: new Date().toISOString(),
          jobUrl: `https://jobs.ashbyhq.com/workplace-conflicts/${fixture.id}`,
        })),
      }),
      { status: 200 },
    )) as typeof fetch;
  try {
    const opts = { boards: [{ source: "ashby" as const, token: "workplace-conflicts" }], defer_salary: true };
    const all = await expandBoards(opts);
    assert.equal(all.jobs.length, cases.length);
    for (const fixture of cases) {
      const job = all.jobs.find((candidate) => candidate.apply_url.endsWith(`/${fixture.id}`))!;
      assert.equal(job.workplace, fixture.workplace, fixture.id);
      assert.equal(job.remote, fixture.remote, fixture.id);
    }
    const remoteOnly = await expandBoards({ ...opts, remote: true });
    assert.deepEqual(
      remoteOnly.jobs.map((job) => job.title).sort(),
      cases
        .filter((c) => c.remote)
        .map((c) => `QA Engineer ${c.id}`)
        .sort(),
    );
    const nonRemote = await expandBoards({ ...opts, remote: false });
    assert.deepEqual(
      nonRemote.jobs.map((job) => job.title).sort(),
      cases
        .filter((c) => !c.remote)
        .map((c) => `QA Engineer ${c.id}`)
        .sort(),
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("a board token becomes a name, or admits it is not one", async () => {
  const { companyFromToken } = await import("../src/core/expandBoards.js");
  // Initials read wrong in title case: ASX, not Asx.
  assert.equal(companyFromToken("asx"), "ASX");
  assert.equal(companyFromToken("fmr"), "FMR");
  assert.equal(companyFromToken("3m"), "3M");
  // Four letters is where the risk flips — these are words, not initials.
  assert.equal(companyFromToken("sage"), "Sage");
  assert.equal(companyFromToken("okta"), "Okta");
  // Three-letter brands that are words are named rather than guessed at.
  assert.equal(companyFromToken("box"), "Box");
  // Wordmarks lower-cased on purpose keep their shape.
  assert.equal(companyFromToken("7shifts"), "7shifts");
  assert.equal(companyFromToken("impact.com"), "Impact.com");
  // ADP addresses a board by a GUID and names the employer nowhere, so the
  // honest answer is no name — not "E95460cb A685 45c6 99ea 7ca0b71dda2c".
  assert.equal(companyFromToken("e95460cb-a685-45c6-99ea-7ca0b71dda2c"), "");
});

test("SmartRecruiters states the arrangement as booleans, and both being false is an answer", async () => {
  const { smartRecruitersWorkplace } = await import("../src/core/expandBoards.js");
  assert.equal(smartRecruitersWorkplace({ remote: false, hybrid: true }), "hybrid");
  assert.equal(smartRecruitersWorkplace({ remote: true, hybrid: false }), "remote");
  assert.equal(smartRecruitersWorkplace({ remote: false, hybrid: false }), "onsite");
  assert.equal(smartRecruitersWorkplace(undefined), null, "no location is not onsite");
  assert.equal(smartRecruitersWorkplace({}), null, "nothing stated is not onsite");
});

test("Workday's detail answers the arrangement, the place and the pay at once", async () => {
  // The date lookup already fetches this response; it was reading only the
  // date and a remote boolean. "2 Locations" is a placeholder that names no
  // place, and Hybrid was flattened away.
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/wday/cxs/") && url.includes("/job/")) {
      return new Response(
        JSON.stringify({
          jobPostingInfo: {
            startDate: new Date().toISOString().slice(0, 10),
            remoteType: "Hybrid",
            location: "Allentown, Pennsylvania, US",
            jobRequisitionLocation: { country: { alpha2Code: "US" } },
            jobDescription: "<p>The salary range for this role is $120,000 - $150,000.</p>",
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobPostings: [
          {
            title: "QA Engineer",
            externalPath: "/job/Allentown/QA-Engineer_R1",
            locationsText: "2 Locations",
            postedOn: "Posted Today",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const r = await expandBoards({
      boards: [{ source: "workday", token: "acme.wd5/acme_careers" }],
      defer_salary: true,
    });
    const [job] = r.jobs;
    assert.equal(job!.workplace, "hybrid");
    assert.equal(job!.location, "Allentown, Pennsylvania, US", "the placeholder is replaced");
    assert.equal(job!.salary, "$120,000 - $150,000");
  } finally {
    globalThis.fetch = original;
  }
});

test("Workday hybrid-remote detail is non-remote and respects the requested filter", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (urlOf(input).includes("/job/")) {
      return new Response(
        JSON.stringify({
          jobPostingInfo: {
            remoteType: "Hybrid Remote",
            jobDescription: "<p>Test our platform.</p>",
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobPostings: [
          {
            title: "QA Engineer",
            externalPath: "/job/Remote/QA-Engineer_R1",
            locationsText: "Remote",
            postedOn: "Posted Today",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const opts = { boards: [{ source: "workday" as const, token: "conflicting.wd5/careers" }], defer_salary: true };
    const all = await expandBoards(opts);
    assert.equal(all.jobs.length, 1);
    assert.equal(all.jobs[0]!.workplace, "hybrid");
    assert.equal(all.jobs[0]!.remote, false);
    const remoteOnly = await expandBoards({ ...opts, remote: true });
    assert.equal(remoteOnly.jobs.length, 0);
    const nonRemote = await expandBoards({ ...opts, remote: false });
    assert.equal(nonRemote.jobs.length, 1);
    assert.equal(nonRemote.jobs[0]!.remote, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("Workday detail filtering refills a capped remote result with the next matching job", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job/")) {
      return new Response(
        JSON.stringify({
          jobPostingInfo: {
            remoteType: url.includes("hybrid") ? "Hybrid Remote" : "Remote",
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobPostings: [
          {
            title: "QA Engineer hybrid",
            externalPath: "/job/Remote/hybrid",
            locationsText: "Remote",
            postedOn: "Posted Today",
          },
          {
            title: "QA Engineer fully remote",
            externalPath: "/job/Remote/fully-remote",
            locationsText: "Remote",
            postedOn: "Posted 1 Day Ago",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const result = await expandBoards({
      boards: [{ source: "workday", token: "refill.wd5/careers" }],
      remote: true,
      limit: 1,
      defer_salary: true,
    });
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0]!.title, "QA Engineer fully remote");
    assert.equal(result.jobs[0]!.remote, true);
    assert.equal(result.jobs[0]!.workplace, "remote");
    assert.equal(
      result.warnings.some((warning) => /Truncated:/.test(warning)),
      false,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("Greenhouse brings descriptions for salary, but not on deferred sweep pages", async () => {
  // Ordinary expansion gets every description once per board so salary needs
  // no per-posting request. A catalog page explicitly defers that work until
  // after cross-page ranking and must keep the lightweight board response.
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(urlOf(input));
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  }) as typeof fetch;

  await expandBoards({ boards: [{ source: "greenhouse", token: "salary-now" }] });
  await expandBoards({ boards: [{ source: "greenhouse", token: "salary-later" }], defer_salary: true });

  assert.match(asked[0]!, /content=true/, "ordinary expansion fetches descriptions in bulk");
  assert.doesNotMatch(asked[1]!, /content=true/, "deferred catalog pages keep the lightweight listing");
});

test("a deferred Greenhouse survivor keeps its board behind an employer-hosted URL", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    if (/\/jobs\/123$/.test(url)) {
      return new Response(
        JSON.stringify({
          content: "<p>The salary range is $120,000 - $150,000.</p>",
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobs: [
          {
            title: "QA Engineer",
            company_name: "Acme",
            absolute_url: "https://careers.acme.example/opening?gh_jid=123",
            location: { name: "Remote" },
            first_published: new Date().toISOString(),
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "greenhouse", token: "private-token" }],
    defer_salary: true,
  });
  assert.doesNotMatch(asked[0]!, /content=true/);

  const { attachSalaries } = await import("../src/core/expandBoards.js");
  await attachSalaries(result.jobs);

  assert.match(asked[1]!, /boards\/private-token\/jobs\/123$/);
  assert.equal(result.jobs[0]!.salary, "$120,000 - $150,000");
});

test("an address that says REMOTE beats a checkbox nobody ticked", async () => {
  const { smartRecruitersWorkplace } = await import("../src/core/expandBoards.js");
  // BlueAlly's Network Automation Engineer: both flags false, city "Remote,
  // REMOTE, us". The card said "Remote" beside the company and carried no
  // remote badge, because the words and the flags were read by different code.
  assert.equal(smartRecruitersWorkplace({ remote: false, hybrid: false, city: "Remote", region: "REMOTE" }), "remote");
  // A real address with both flags false is still onsite.
  assert.equal(smartRecruitersWorkplace({ remote: false, hybrid: false, city: "Bangalore" }), "onsite");
  // A flag that is set is believed over anything the address says.
  assert.equal(smartRecruitersWorkplace({ remote: true, hybrid: false, city: "Austin" }), "remote");
  assert.equal(smartRecruitersWorkplace({ remote: false, hybrid: true, city: "Remote" }), "hybrid");
});

test("a calendar date does not become an hours-old claim", async () => {
  // Workday's detail states startDate, a day with no time, filled in as
  // midnight. That is better than "Posted 2 Days Ago" and worth taking — but
  // "high" means a stated timestamp, and a date cannot support one.
  const original = globalThis.fetch;
  const today = new Date().toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/wday/cxs/") && url.includes("/job/")) {
      return new Response(JSON.stringify({ jobPostingInfo: { startDate: today } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        jobPostings: [
          {
            title: "QA Engineer",
            externalPath: "/job/x/QA-Engineer_R1",
            locationsText: "Austin, TX",
            postedOn: "Posted Today",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const r = await expandBoards({ boards: [{ source: "workday", token: "acme.wd5/acme_careers" }] });
    assert.equal(r.jobs[0]!.posted_at, today, "the sharper date is still taken");
    assert.equal(r.jobs[0]!.freshness_confidence, "medium", "but only to the day");
  } finally {
    globalThis.fetch = original;
  }
});

test("a description already fetched for pay is kept as the snippet", async () => {
  // Workday publishes no description in its board listing, so its cards had no
  // snippet — while the pay lookup fetched each posting, read the salary out of
  // the description and dropped the rest.
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/wday/cxs/") && url.includes("/job/")) {
      return new Response(
        JSON.stringify({
          jobPostingInfo: {
            startDate: new Date().toISOString().slice(0, 10),
            jobDescription: "<p>We are looking for a QA Engineer to own quality across the platform.</p>",
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        jobPostings: [
          {
            title: "QA Engineer",
            externalPath: "/job/x/QA-Engineer_R1",
            locationsText: "Austin, TX",
            postedOn: "Posted Today",
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const r = await expandBoards({ boards: [{ source: "workday", token: "acme.wd5/acme_careers" }] });
    assert.match(r.jobs[0]!.snippet, /own quality across the platform/);
    assert.ok(r.jobs[0]!.snippet.length <= 300, "kept short, like every other snippet");
  } finally {
    globalThis.fetch = original;
  }
});

test("an employer that names itself in its description is named", async () => {
  const { employerFromDescription } = await import("../src/core/expandBoards.js");
  // ADP publishes no employer anywhere in its API, so the description is the
  // only place the company appears — written there by the company.
  assert.equal(
    employerFromDescription("Applied Composites (AC) is seeking an Engineer. Applied Composites builds structures."),
    "Applied Composites",
  );
  assert.equal(
    employerFromDescription(
      "Summary Core Molding Technologies is seeking a Quality Engineer. Core Molding Technologies runs plants.",
    ),
    "Core Molding Technologies",
    "a heading in front of the name is trimmed, not treated as part of it",
  );
  assert.equal(
    employerFromDescription("Join NS2 Mission and help ensure quality. NS2 Mission supports customers."),
    "NS2 Mission",
  );
});

test("a name said once, or no name at all, is not guessed at", async () => {
  const { employerFromDescription } = await import("../src/core/expandBoards.js");
  // Repetition is the evidence. A company names itself more than once; a
  // customer, a certification or a city mentioned in passing does not.
  assert.equal(employerFromDescription("Acme Corp is a great client of ours. We do other work too."), "");
  assert.equal(employerFromDescription("Location: Clifton New Jersey - Onsite Only - Monday to Friday."), "");
  assert.equal(employerFromDescription("The Quality Engineer is responsible for military programs."), "");
  assert.equal(employerFromDescription(""), "");
  assert.equal(employerFromDescription(null), "");
});

// --- Paylocity pay and employer ---------------------------------------------
// Paylocity's board JSON truncates every Description to a little over a hundred
// characters, and its token is a UUID, so a posting came back with no pay and no
// company however plainly its own page stated both. ClassLink's three Quality
// Engineer roles printed "Salary Description 90,000.00-100,000.00" at the very
// bottom of the page and were reported as stating no pay.

const PAYLOCITY_BOARD = JSON.stringify({
  Jobs: [
    {
      JobId: 4468557,
      JobTitle: "Quality Engineer (IC2)",
      LocationName: "Remote",
      IsRemote: true,
      PublishedDate: new Date().toISOString(),
      Description:
        "At ClassLink, we believe learning should be accessible, engaging, and empowering for every student, every educ",
    },
  ],
});

const PAYLOCITY_DETAIL = `<html><head><title>Classlink Inc - Quality Engineer (IC2)</title></head>
  <body><p>We test things. Learn more at www.classlink.com.</p>
  <div>Salary Description 90,000.00-100,000.00</div></body></html>`;

function stubPaylocity(detail: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/recruiting/jobs/Details/")) return new Response(detail, { status: 200 });
    return new Response(PAYLOCITY_BOARD, { status: 200 });
  }) as typeof fetch;
}

test("Paylocity pay is read from the posting's own page", async () => {
  stubPaylocity(PAYLOCITY_DETAIL);
  const r = await expandBoards({
    boards: [{ source: "paylocity", token: "13331849-87b2-4cc9-a4bf-5880f11fe8ab" }],
    freshness_hours: 24,
    defer_salary: false,
  });
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0]!.salary, "90,000.00-100,000.00");
});

test("Paylocity names the employer its UUID token cannot", async () => {
  stubPaylocity(PAYLOCITY_DETAIL);
  const r = await expandBoards({
    boards: [{ source: "paylocity", token: "13331849-87b2-4cc9-a4bf-5880f11fe8ab" }],
    freshness_hours: 24,
    defer_salary: false,
  });
  assert.equal(r.jobs[0]!.company, "Classlink Inc");
});

test("a Paylocity page that states no pay reports none", async () => {
  // A miss is the preferred failure: no figure must be invented from the page's
  // other numbers.
  stubPaylocity(`<html><head><title>Classlink Inc - Quality Engineer (IC2)</title></head>
    <body><p>5 years of experience. Founded in 1998. Team of 200.</p></body></html>`);
  const r = await expandBoards({
    boards: [{ source: "paylocity", token: "13331849-87b2-4cc9-a4bf-5880f11fe8ab" }],
    freshness_hours: 24,
    defer_salary: false,
  });
  assert.equal(r.jobs[0]!.salary, null);
});

test("paylocityEmployer strips the job title, not the first dash", () => {
  // Employers put dashes in their own names, so splitting on the first one
  // truncates them.
  assert.equal(
    paylocityEmployer("<title>Smith - Jones Inc - Senior QA Engineer</title>", "Senior QA Engineer"),
    "Smith - Jones Inc",
  );
  assert.equal(paylocityEmployer("<title>Classlink Inc - QA Engineer</title>", "QA Engineer"), "Classlink Inc");
  assert.equal(paylocityEmployer("<title>Acme &amp; Co - QA Engineer</title>", "QA Engineer"), "Acme & Co");
  // A title tag carrying only the job title names no employer.
  assert.equal(paylocityEmployer("<title>QA Engineer</title>", "QA Engineer"), "");
  assert.equal(paylocityEmployer("<html>no title at all</html>", "QA Engineer"), "");
});

/**
 * A sweep reads a board without descriptions, because it has no use for them.
 * A keyword search needs them. Both used to answer from the same cache entry,
 * so a keyword search that ran after a sweep matched every keyword against an
 * empty string and reported no results — a confident, complete-looking empty
 * answer, which is the worst shape this bug can take. Measured against
 * GitLab's real board, all 33 "Kubernetes" matches disappeared.
 */
test("a keyword search is not answered from a sweep's text-less cache entry", async (t) => {
  t.after(() => {
    globalThis.fetch = realFetch;
    resetBoardCache();
  });
  resetBoardCache();

  // A counter object: assert.equal narrows a plain number to its asserted literal.
  const reads = { withText: 0, withoutText: 0 };
  const totalReads = () => reads.withText + reads.withoutText;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const wantsContent = url.includes("content=true");
    if (wantsContent) reads.withText++;
    else reads.withoutText++;
    return {
      status: 200,
      ok: true,
      url,
      json: async () => ({
        jobs: [
          {
            title: "Backend Engineer",
            company_name: "Acme",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            location: { name: "Remote" },
            first_published: hoursAgo(1),
            ...(wantsContent ? { content: "We run everything on Kubernetes." } : {}),
          },
        ],
      }),
      text: async () => "",
    } as Response;
  }) as typeof fetch;

  const board = [{ source: "greenhouse" as const, token: "acme" }];
  const MAX_AGE = 30 * 60_000;

  // The sweep: no keywords, salary deferred, so no descriptions are fetched.
  await expandBoards({
    boards: board,
    roles: ["Engineer"],
    freshness_hours: 24,
    limit: 0,
    defer_salary: true,
    max_age_ms: MAX_AGE,
  });
  assert.equal(reads.withText, 0, "a deferred-salary read asks for no descriptions");

  // The keyword search: must go back for the text rather than reuse that entry.
  const kw = await expandBoards({
    boards: board,
    keywords: ["Kubernetes"],
    freshness_hours: 24,
    limit: 0,
    max_age_ms: MAX_AGE,
  });
  assert.equal(reads.withText, 1, "the keyword search fetched descriptions rather than reusing the text-less entry");
  assert.equal(kw.jobs.length, 1, "the keyword match survives the warm cache");

  // And the richer entry now serves a reader that does not need text, without
  // a third request.
  const before = totalReads();
  const plain = await expandBoards({
    boards: board,
    roles: ["Engineer"],
    freshness_hours: 24,
    limit: 0,
    defer_salary: true,
    max_age_ms: MAX_AGE,
  });
  assert.equal(totalReads(), before, "a text-free read reuses the richer entry");
  assert.equal(plain.jobs.length, 1);
});

/**
 * A board can be recorded unreachable under its bare token and then answer a
 * request that stores under `token:text`. Clearing only the key just written
 * leaves the older failure standing, and it short-circuits the next
 * cache-enabled read of the plain variant — of a board that has demonstrably
 * just replied.
 */
test("a successful text-bearing read clears the board's failure marker", async (t) => {
  t.after(() => {
    globalThis.fetch = realFetch;
    resetBoardCache();
  });
  resetBoardCache();
  const MAX_AGE = 30 * 60_000;
  const board = [{ source: "greenhouse" as const, token: "acme" }];

  // First: the board is down. That is recorded against the bare token.
  globalThis.fetch = (async () =>
    ({ ok: false, status: 404, url: "", json: async () => ({}), text: async () => "" }) as Response) as typeof fetch;
  const down = await expandBoards({
    boards: board,
    roles: ["Engineer"],
    freshness_hours: 24,
    limit: 0,
    defer_salary: true,
    max_age_ms: MAX_AGE,
  });
  assert.equal(down.jobs.length, 0);

  // Then it recovers, and a keyword search reads it — storing under :text.
  let served = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    served++;
    return {
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({
        jobs: [
          {
            title: "Backend Engineer",
            company_name: "Acme",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            location: { name: "Remote" },
            first_published: hoursAgo(1),
            content: "We run Kubernetes.",
          },
        ],
      }),
      text: async () => "",
    } as Response;
  }) as typeof fetch;
  // max_age_ms: 0 — an uncached read, which is what skips the unreachable
  // check. This is the path that leaves the stale marker behind.
  const kw = await expandBoards({ boards: board, keywords: ["Kubernetes"], freshness_hours: 24, limit: 0 });
  assert.equal(kw.jobs.length, 1, "the recovered board is read");

  // Now a cache-enabled plain read, with the :text entry already too old to
  // serve it. That is what lets the request reach the unreachable check — the
  // superset fallback would otherwise mask the stale marker entirely, which is
  // why this needs an expiry rather than just a second call.
  await new Promise((r) => setTimeout(r, 5));
  const plain = await expandBoards({
    boards: board,
    roles: ["Engineer"],
    freshness_hours: 24,
    limit: 0,
    defer_salary: true,
    max_age_ms: 1,
  });
  assert.equal(plain.jobs.length, 1, "the stale failure no longer suppresses the board");
  assert.ok(served >= 1);
});

/**
 * Greenhouse descriptions are fetched so pay can be read out of them, and the
 * fetcher does that as it parses — by the time the postings are returned,
 * `salary` is set and nothing else reads `text`. Keeping it was 95% of what an
 * expansion retained: GitLab's board cost 3,832KB cached, 3,597KB of it
 * description, for 221 postings none of which matched.
 *
 * The prune is only safe because the cache key records which variant an entry
 * is, so a keyword search can never be handed the pruned copy.
 */
test("descriptions are not cached when nothing asked for them", async (t) => {
  t.after(() => {
    globalThis.fetch = realFetch;
    resetBoardCache();
  });
  resetBoardCache();
  const MAX_AGE = 30 * 60_000;
  const board = [{ source: "greenhouse" as const, token: "acme" }];
  // Entries are stored compressed, so a repeated phrase would shrink to nothing
  // and the assertion below would compare two equally tiny numbers. A hash
  // chain is deterministic and has no structure to compress.
  let block = createHash("sha256").update("desc").digest("hex");
  let LONG = "";
  while (LONG.length < 40_000) {
    LONG += block + " ";
    block = createHash("sha256").update(block).digest("hex");
  }
  LONG += " Kubernetes ";

  globalThis.fetch = (async (input: RequestInfo | URL) =>
    ({
      status: 200,
      ok: true,
      url: urlOf(input),
      json: async () => ({
        jobs: [
          {
            title: "Backend Engineer",
            company_name: "Acme",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            location: { name: "Remote" },
            first_published: hoursAgo(1),
            content: `<p>${LONG} The salary is $100,000 - $120,000.</p>`,
          },
        ],
      }),
      text: async () => "",
    }) as Response) as typeof fetch;

  // Salary is read from the description, and the description is then dropped.
  const plain = await expandBoards({
    boards: board,
    roles: ["Engineer"],
    freshness_hours: 24,
    limit: 0,
    max_age_ms: MAX_AGE,
  });
  assert.equal(plain.jobs.length, 1);
  assert.match(String(plain.jobs[0]!.salary), /100,000/, "pay was still read out of the description");
  const pruned = boardCacheStats().bytes;

  // A keyword search needs the text, so it is kept for that entry.
  resetBoardCache();
  const kw = await expandBoards({
    boards: board,
    keywords: ["Kubernetes"],
    freshness_hours: 24,
    limit: 0,
    max_age_ms: MAX_AGE,
  });
  assert.equal(kw.jobs.length, 1, "the keyword still matches against the text");
  const kept = boardCacheStats().bytes;

  assert.ok(pruned * 4 < kept, `the pruned entry is far smaller: ${pruned}B vs ${kept}B`);
});

test("Workday refill caps detail attempts across boards and still returns other sources", async (t) => {
  for (const [limit, remote, expectedAttempts, failDetails] of [
    [1, true, 5, false],
    [5, true, 25, false],
    [20, false, 50, false],
    [0, true, 50, false],
    [5, true, 25, true],
  ] as const) {
    await t.test(`limit ${limit}, remote ${remote}, failures ${failDetails}`, async () => {
      resetBoardCache();
      let detailAttempts = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        if (url.includes("ashbyhq")) {
          return new Response(
            JSON.stringify({
              jobs: [
                {
                  id: "already-classified",
                  title: "QA Engineer other source",
                  location: "Chicago",
                  publishedAt: hoursAgo(23),
                  workplaceType: remote ? "Remote" : "Hybrid",
                  isRemote: remote,
                  jobUrl: "https://jobs.ashbyhq.com/budget-survivor/already-classified",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/job/")) {
          detailAttempts++;
          if (failDetails) return new Response("Unavailable", { status: 500 });
          return new Response(JSON.stringify({ jobPostingInfo: { remoteType: remote ? "Hybrid" : "Remote" } }), {
            status: 200,
          });
        }
        const offset = rec(JSON.parse(typeof init?.body === "string" ? init.body : "{}")).offset as number;
        return new Response(
          JSON.stringify({
            total: 40,
            jobPostings: Array.from({ length: 20 }, (_, i) => ({
              title: `QA Engineer specialty ${offset + i}`,
              externalPath: `/job/Remote/qa-${offset + i}`,
              locationsText: failDetails ? "Chicago" : "Remote",
              postedOn: "Posted Today",
            })),
          }),
          { status: 200 },
        );
      }) as typeof fetch;
      const result = await expandBoards({
        boards: [
          { source: "workday", token: "budget-first.wd5/careers" },
          { source: "workday", token: "budget-second.wd5/careers" },
          { source: "ashby", token: "budget-survivor" },
        ],
        remote,
        limit,
        defer_salary: true,
        freshness_hours: 48,
      });
      assert.equal(detailAttempts, expectedAttempts);
      assert.equal(result.jobs.length, 1);
      assert.equal(result.jobs[0]!.source, "ashby");
      assert.equal(result.jobs[0]!.remote, remote);
      assert.ok(result.warnings.some((warning) => /Workday detail budget reached.*skipped/.test(warning)));
      assert.ok(!result.warnings.some((warning) => /were published in the last/.test(warning)));
    });
  }
});

test("a named company whose listed boards may be different employers is read in full and flagged", async () => {
  // The shipped list has "AD Solutions" as a German biogas firm on JOIN and a US office supplier on JazzHR.
  globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
  const result = await expandBoards({ companies: ["AD Solutions"], roles: ["QA Engineer"], freshness_hours: 24 });
  const warning = result.warnings.find((w) => w.includes("may be different employers"));
  assert.ok(warning, result.warnings.join("\n"));
  assert.match(warning, /join:ads-biogas \(environmental services, germany\)/);
  assert.match(warning, /jazzhr:adsolutions \(business supplies and equipment, united states\)/);
  assert.match(warning, /`boards`/);
  assert.doesNotMatch(warning, /were read/, "said before any board is fetched, so it cannot claim they answered");
});

test("a named company whose only board belongs to someone else is reported, never expanded", async () => {
  // #95: amazon.zohorecruit.com is a real portal, and it is AudioTronix's.
  const portal =
    '<meta property="og:site_name" content="AudioTronix">' +
    '<input value="[{&#34;id&#34;:&#34;1&#34;,&#34;Posting_Title&#34;:&#34;QA Engineer&#34;}]" id="jobs">';
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input) === "https://amazon.zohorecruit.com/jobs/Careers"
      ? new Response(portal, { status: 200 })
      : new Response("", { status: 404 })) as typeof fetch;
  const result = await expandBoards({ companies: ["Amazon"], roles: ["QA Engineer"], freshness_hours: 24 * 30 });
  assert.deepEqual(result.jobs, []);
  assert.ok(
    result.warnings.some((w) => w.includes('zoho:amazon names itself "AudioTronix"') && w.includes("`boards`")),
    result.warnings.join("\n"),
  );
});

test("a board reached by URL is remembered under the name it states, not one made from its token", async () => {
  // An earlier run guessed a name; the board's own statement replaces it.
  recordLearnedBoards([{ source: "greenhouse", token: "zzfixture-sighted", name: "Zzfixture Guess" }]);
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    urlOf(input).startsWith("https://boards-api.greenhouse.io/v1/boards/zzfixture-sighted/jobs")
      ? Response.json({
          jobs: [
            { title: "Sales", company_name: "  ", absolute_url: "" },
            { title: "QA Engineer", company_name: " Brightmoor Tutoring ", absolute_url: "" },
          ],
        })
      : new Response("", { status: 404 })) as typeof fetch;
  const result = await expandBoards({
    urls: ["https://boards.greenhouse.io/zzfixture-sighted", "https://boards.greenhouse.io/zzfixture-gone"],
    defer_salary: true,
  });
  const learned = readLearned();
  assert.equal(learned.find((b) => b.token === "zzfixture-sighted")?.name, "Brightmoor Tutoring");
  assert.equal(
    learned.some((b) => b.token === "zzfixture-gone"),
    false,
    "a board that did not answer is not remembered",
  );
  assert.equal(
    result.warnings.some((w) => w.startsWith("Skipped") || w.startsWith("Not used")),
    false,
    result.warnings.join("\n"),
  );
});

test("each board turned away for a named company is listed with why, and a company found elsewhere is not", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url === "https://api.ashbyhq.com/posting-api/job-board/zzfixtureaka") return Response.json({ jobs: [] });
    if (url === "https://amazon.zohorecruit.com/jobs/Careers") {
      return new Response('<meta property="og:site_name" content="AudioTronix"><input value="[]" id="jobs">', {
        status: 200,
      });
    }
    // Greenhouse is probed first and names someone else; Zoho, probed later, is the company's own.
    if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/zzfixturefound/jobs")) {
      return Response.json({ jobs: [{ title: "QA", company_name: "Hitch", absolute_url: "" }] });
    }
    if (url === "https://zzfixturefound.zohorecruit.com/jobs/Careers") {
      return new Response('<meta property="og:site_name" content="Zzfixturefound"><input value="[]" id="jobs">', {
        status: 200,
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const result = await expandBoards({
    companies: ["Amazon", "Zzfixtureaka Case Management", "Zzfixturefound"],
    roles: ["QA"],
  });
  const refused = result.warnings.filter((w) => w.startsWith("Not used"));
  assert.deepEqual(refused, [
    "Not used, because nothing shows the board is that company's: " +
      'zoho:amazon names itself "AudioTronix"; ' +
      'ashby:zzfixtureaka names no company, and "zzfixtureaka" is only the first word of "Zzfixtureaka Case Management". ' +
      "Pass one in `boards` to read it anyway.",
  ]);
  const clean = await expandBoards({ companies: ["Zzfixturefound"], roles: ["QA"] });
  assert.equal(
    clean.warnings.some((w) => w.startsWith("Not used")),
    false,
    "nothing turned away for a company that resolved",
  );
});

/** The address test/helpers/noNetwork.ts gives every name, restored after a test that changes it. */
const publicDns = async () => ({ address: "93.184.216.34" });

test("a board whose token names a private or malformed host is skipped before anything is asked of it", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(urlOf(input));
    return new Response("", { status: 404 });
  }) as typeof fetch;
  setDnsLookupForTests(async (host) => ({
    address: host.endsWith("private.example") ? "10.0.0.7" : "93.184.216.34",
  }));
  try {
    const result = await expandBoards({
      boards: [
        { source: "zoho", token: "169.254.169.254" },
        { source: "zoho", token: "careers.private.example" },
        { source: "oracle", token: "10.0.0.1:CX_1" },
        { source: "workday", token: "a@127.0.0.1#/site" },
        // A host that only begins like Oracle's own domain is someone else's.
        { source: "oracle", token: "acme.fa.oraclecloud.com.private.example:CX_1" },
        { source: "oracle", token: "acme.fa.us2.oraclecloud.com:CX_1" },
      ],
      roles: ["QA Engineer"],
    });
    assert.deepEqual(
      asked.map((url) => new URL(url).hostname),
      ["acme.fa.us2.oraclecloud.com"],
      "only Oracle's own host is asked",
    );
    assert.ok(
      result.warnings.includes(
        "Skipped 5 board(s) whose host could not be confirmed as a public web address: " +
          "zoho:169.254.169.254, zoho:careers.private.example, oracle:10.0.0.1:CX_1, " +
          "workday:a@127.0.0.1#/site, oracle:acme.fa.oraclecloud.com.private.example:CX_1.",
      ),
      result.warnings.join("\n"),
    );
    // Returned as data too, so a sweep can list them among the boards it never read.
    assert.deepEqual(
      result.meta.boards_rejected?.map((b) => `${b.source}:${b.token}:${b.reason}`),
      [
        "zoho:169.254.169.254:unconfirmed_host",
        "zoho:careers.private.example:unconfirmed_host",
        "oracle:10.0.0.1:CX_1:unconfirmed_host",
        "workday:a@127.0.0.1#/site:unconfirmed_host",
        "oracle:acme.fa.oraclecloud.com.private.example:CX_1:unconfirmed_host",
      ],
    );
  } finally {
    setDnsLookupForTests(publicDns);
  }
});

test("a Zoho detail page is not asked for once its host resolves privately", async () => {
  const asked: string[] = [];
  const portal =
    '<meta property="og:site_name" content="Zzfixture Rebind">' +
    '<input value="[{&#34;id&#34;:&#34;9&#34;,&#34;Posting_Title&#34;:&#34;QA Engineer&#34;}]" id="jobs">';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    return url === "https://careers.zzfixture-rebind.example/jobs/Careers"
      ? new Response(portal, { status: 200 })
      : new Response("", { status: 404 });
  }) as typeof fetch;
  let lookups = 0;
  setDnsLookupForTests(async () => ({ address: ++lookups === 1 ? "93.184.216.34" : "10.0.0.8" }));
  try {
    await expandBoards({
      boards: [{ source: "zoho", token: "careers.zzfixture-rebind.example" }],
      roles: ["QA Engineer"],
      freshness_hours: 24 * 30,
    });
    assert.deepEqual(
      asked,
      ["https://careers.zzfixture-rebind.example/jobs/Careers"],
      "the portal, and no detail page",
    );
  } finally {
    setDnsLookupForTests(publicDns);
  }
});

test("a Workday job posted today is read ahead of one 23 hours old at any time of day", async (t) => {
  for (const clock of ["2026-12-19T00:30:00Z", "2026-12-19T12:00:00Z", "2026-12-19T23:30:00Z"]) {
    await t.test(clock, async (t) => {
      const now = Date.parse(clock);
      t.mock.timers.enable({ apis: ["Date"], now });
      resetBoardCache();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = urlOf(input);
        const body = url.includes("ashbyhq")
          ? {
              jobs: [
                {
                  id: "older",
                  title: "QA Engineer",
                  location: "Chicago",
                  publishedAt: new Date(now - 23 * 3_600_000).toISOString(),
                  jobUrl: "https://jobs.ashbyhq.com/clock-ashby/older",
                },
              ],
            }
          : url.includes("/job/")
            ? { jobPostingInfo: {} }
            : {
                total: 1,
                jobPostings: [
                  {
                    title: "QA Engineer",
                    externalPath: "/job/Chicago/qa-1",
                    locationsText: "Chicago",
                    postedOn: "Posted Today",
                  },
                ],
              };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch;
      const result = await expandBoards({
        boards: [
          { source: "ashby", token: "clock-ashby" },
          { source: "workday", token: "clock-workday.wd5/careers" },
        ],
        limit: 1,
        freshness_hours: 48,
      });
      assert.equal(result.jobs[0]?.source, "workday");
    });
  }
});
