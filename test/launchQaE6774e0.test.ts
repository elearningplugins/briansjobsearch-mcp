import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { CliUsageError, listFlag } from "../src/cli/args.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { dedupeExact } from "../src/core/dedupe.js";
import { expandBoards, goHirePageDate, plainText } from "../src/core/expandBoards.js";
import { learnedContribution } from "../src/core/learnedBoards.js";
import { locationLabel, parseLocation } from "../src/core/location.js";
import { normalizeUrl } from "../src/core/normalize.js";
import { searchFit } from "../src/core/searchFit.js";
import type { Job } from "../src/core/types.js";
import { knownEmployer, verifyJobs } from "../src/core/verifyJobs.js";
import { extractSalary } from "../src/enrich/salary.js";
import { renderReport } from "../src/report/html.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from the e6774e0 launch QA run: perks read as salary, Indian cities read as Indiana, lost employer names, one opening under several links, expired GoHire postings, weak ranking, case-variant contributions and empty CLI list items. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const job = (over: Partial<Job>): Job => ({
  id: "1",
  title: "Engineer",
  company: "Acme",
  location: "",
  remote: false,
  posted_at: null,
  freshness_confidence: "low",
  source: "greenhouse",
  apply_url: "https://example.com/1",
  snippet: "",
  salary: null,
  ...over,
});

// --- a perk is not the salary ---

test("a development allowance is not reported as salary", () => {
  const flodesk =
    "Competitive salary + 13th-month bonus Performance bonuses based on company and individual contributions Stock options for high contributors Personal development allowance up to $1,000/year Comprehensive healthcare coverage";
  assert.equal(extractSalary(flodesk), "");
  assert.equal(extractSalary("Learning stipend of $2,000 per year"), "");
  assert.equal(extractSalary("A $3,000 annual stipend for your home office"), "");
  assert.equal(extractSalary("Wellness reimbursement: $100/month"), "");
});

test("a real salary beside a perk is still read", () => {
  assert.equal(extractSalary("Salary range: $120,000 - $150,000 per year"), "$120,000 - $150,000 per year");
  assert.equal(extractSalary("Salary: $90,000/year plus a $5,000 signing bonus"), "$90,000/year");
  assert.equal(extractSalary("Learning budget $1,000/year. Base salary $95,000 - $110,000"), "$95,000 - $110,000");
});

// --- IN is India when the city says so ---

test("an Indian city with IN is India, not Indiana", () => {
  for (const [raw, city] of [
    ["Pune, IN", "Pune"],
    ["Chennai, IN", "Chennai"],
    ["Hyderabad, IN", "Hyderabad"],
    ["Bangalore, IN", "Bengaluru"],
  ] as const) {
    const parsed = parseLocation(raw);
    assert.equal(parsed.country, "India", raw);
    assert.equal(parsed.city, city, raw);
    assert.doesNotMatch(locationLabel(raw), /United States/, raw);
  }
});

test("a US city with IN or CA keeps its state", () => {
  assert.equal(parseLocation("Indianapolis, IN").country, "United States");
  assert.equal(parseLocation("Palo Alto, CA").country, "United States");
  assert.equal(parseLocation("Toronto, CA").country, "Canada");
});

test("Workday's stated requisition country outranks a two-letter guess", async () => {
  const today = new Date().toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("/job/")) {
      return Response.json({
        jobPostingInfo: {
          startDate: today,
          location: "Nagpur, IN",
          jobRequisitionLocation: { descriptor: "Nagpur, IN", country: { descriptor: "India", alpha2Code: "IN" } },
        },
      });
    }
    return Response.json({
      total: 1,
      jobPostings: [
        {
          title: "Mobile Application Software Engineer",
          externalPath: "/job/Nagpur-IN/Mobile-Application-Software-Engineer_JR1",
          locationsText: "Nagpur, IN",
          postedOn: "Posted Today",
        },
      ],
    });
  }) as typeof fetch;
  const { jobs } = await expandBoards({
    boards: [{ source: "workday", token: "toro.wd1/careers" }],
    freshness_hours: 48,
    limit: 0,
  });
  assert.equal(jobs.length, 1);
  assert.equal(parseLocation(jobs[0]!.location).country, "India");
});

// --- employer names survive verification ---

test("a verified link takes the catalog's name when the platform gives none or only its board ID", () => {
  assert.equal(
    knownEmployer("bjakcareer", "https://jobs.ashbyhq.com/bjakcareer/0c0a3900-2247-432e-a087-a774220a9a8c"),
    "Bjak",
  );
  const adp =
    "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=340bcf7f-6e2a-408c-8463-00c0e70177ce&jobId=9201484318719_2";
  assert.equal(knownEmployer("", adp), "Engineering & Computer Simulations");
  assert.equal(knownEmployer("Someone Else Inc", adp), "Someone Else Inc", "a stated name is kept");
  assert.equal(knownEmployer("", "https://example.com/careers/1"), "", "no name is made up");
});

test("escaped markup reads as plain text, with no leftover &amp;", () => {
  assert.equal(
    plainText("&lt;p&gt;Imagine One Technology &amp;amp; Management&lt;/p&gt;"),
    "Imagine One Technology & Management",
  );
  assert.equal(plainText("<p>Tom &amp; Jerry</p>"), "Tom & Jerry");
});

test("a verified ADP posting's snippet has no encoded ampersand", async () => {
  const CID = "9dee4cd7-0ebc-4589-b912-3bc26e52e1f3";
  const ITEM = "9201087920744_12";
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes(`/job-requisitions/${ITEM}`)) {
      return Response.json({
        itemID: ITEM,
        requisitionTitle: "Software Tester Engineer",
        postDate: `${yesterday}T06:49:00`,
        requisitionDescription:
          "&lt;p&gt;Imagine One Technology &amp;amp; Management is currently seeking testers.&lt;/p&gt;",
        requisitionLocations: [{ nameCode: { shortName: "Keyport, WA, US" } }],
      });
    }
    return new Response('<html><body><div id="app"></div></body></html>', { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  const link = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${CID}&jobId=${ITEM}`;
  const result = await verifyJobs({ urls: [link], freshness_hours: 168 });
  assert.equal(result.jobs.length, 1);
  assert.match(result.jobs[0]!.snippet, /^Imagine One Technology & Management/);
});

// --- one opening, one row ---

test("one Oracle requisition under several site names is one posting", () => {
  const host = "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites";
  const keys = new Set(
    ["CX", "CX_45001", "CX_1", "jobsearch"].map((site) => normalizeUrl(`${host}/${site}/job/354902`)),
  );
  assert.equal(keys.size, 1);
  assert.notEqual(normalizeUrl(`${host}/CX/job/354902`), normalizeUrl(`${host}/CX/job/354903`));
});

test("Workday links differing only in the site name's case are one posting", () => {
  const a = "https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/Galway-Ireland/Software-Engineer_2028919";
  const b = "https://cisco.wd5.myworkdayjobs.com/en-US/cisco_careers/job/Galway-Ireland/Software-Engineer_2028919";
  assert.equal(normalizeUrl(a), normalizeUrl(b));
});

test("Downer's requisition under two site names and two employer names is kept once", () => {
  const host = "https://fa-exfs-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites";
  const rows = dedupeExact([
    job({ company: "Downer Group", title: "Software Engineer", source: "oracle", apply_url: `${host}/CX/job/732629` }),
    job({
      company: "Downer",
      title: "Software Engineer",
      source: "oracle",
      apply_url: `${host}/CareersAtDowner/job/732629`,
    }),
  ]);
  assert.equal(rows.length, 1);
});

// --- GoHire's expired postings ---

const ld = (body: object) =>
  `<html><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", ...body })}</script></html>`;

test("a GoHire page past its stated expiry reads as expired, and a live one gives its date", () => {
  const url = "https://jobs.gohire.io/aisensy-qelpxdae/software-engineer-92705/";
  assert.equal(
    goHirePageDate(ld({ title: "Software Engineer", datePosted: "2026-08-14", validThrough: "2026-09-14" }), url),
    "expired",
  );
  const today = new Date().toISOString().slice(0, 10);
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  assert.equal(
    goHirePageDate(ld({ title: "Software Engineer", datePosted: today, validThrough: later }), url)?.slice(0, 10),
    today,
  );
});

test("expand_boards leaves out a GoHire posting whose expiry has passed", async () => {
  const today = new Date().toISOString().slice(0, 10);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.endsWith("-92705/"))
      return new Response(ld({ title: "Software Engineer", datePosted: "2026-08-14", validThrough: "2026-09-14" }));
    if (url.endsWith("-92706/")) return new Response(ld({ title: "Senior Software Engineer", datePosted: today }));
    return new Response(
      '<a href="https://jobs.gohire.io/aisensy-qelpxdae/software-engineer-92705/">x</a><a href="https://jobs.gohire.io/aisensy-qelpxdae/senior-software-engineer-92706/">y</a>',
    );
  }) as typeof fetch;
  const { jobs } = await expandBoards({
    boards: [{ source: "gohire", token: "aisensy-qelpxdae" }],
    roles: ["Software Engineer"],
    freshness_hours: 8760,
    include_undated: true,
    limit: 0,
  });
  assert.deepEqual(
    jobs.map((j) => j.apply_url),
    ["https://jobs.gohire.io/aisensy-qelpxdae/senior-software-engineer-92706/"],
  );
  assert.equal(jobs[0]!.posted_at?.slice(0, 10), today);
});

// --- ranking ---

test("a title from another engineering discipline ranks below the software titles", () => {
  const fit = searchFit({ roles: ["Backend Engineer"], location: "London", keywords: ["Python"] });
  const at = (title: string, snippet = "") =>
    job({
      title,
      snippet,
      location: "London, United Kingdom",
      posted_at: "2026-12-16T00:00:00Z",
      freshness_confidence: "high",
    });
  const order = [
    at("Mobile Electrical Engineer"),
    at("Software Engineer"),
    at("Platform Engineer", "We use Python"),
    at("Backend Engineer"),
  ]
    .sort(fit.compare)
    .map((j) => j.title);
  assert.deepEqual(order, ["Backend Engineer", "Platform Engineer", "Software Engineer", "Mobile Electrical Engineer"]);
});

// --- report and contribution ---

test("a low-confidence date is labelled an estimate, not unknown", () => {
  const html = renderReport({
    jobs: [job({ posted_at: new Date().toISOString().slice(0, 10), source: "workday" })],
    now: Date.now(),
  });
  assert.match(html, /date estimated/);
  assert.doesNotMatch(html, />date unknown</);
});

test("a learned board that differs from a shipped one only in case is not contributed", () => {
  const seen = new Date().toISOString();
  const learned = [
    { source: "workday", token: "cisco.wd5/Cisco_Careers", name: "Cisco", first_seen: seen, last_seen: seen },
    { source: "workday", token: "new.wd1/Careers", name: "New", first_seen: seen, last_seen: seen },
    { source: "workday", token: "new.wd1/careers", name: "New", first_seen: seen, last_seen: seen },
  ];
  const shipped = [
    { source: "workday" as const, token: "cisco.wd5/cisco_careers", name: "Cisco", industry: "", country: "" },
  ];
  assert.deepEqual(
    learnedContribution(learned, shipped).map((c) => c.token.toLowerCase()),
    ["new.wd1/careers"],
  );
});

// --- the command line refuses an empty list item ---

test("a trailing comma in a CLI list is refused, not ignored", () => {
  assert.throws(() => listFlag({ sources: "ashby," }, "sources"), CliUsageError);
  assert.throws(() => listFlag({ roles: "QA Engineer,,SDET" }, "roles"), CliUsageError);
  assert.deepEqual(listFlag({ sources: "ashby, lever" }, "sources"), ["ashby", "lever"]);
});
