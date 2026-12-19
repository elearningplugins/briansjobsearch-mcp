import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { verifyJobs } from "../src/core/verifyJobs.js";
import { checkLiveness } from "../src/core/liveness.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";

/** UltiPro's posting page holds the job only in a script, and answers 200 for a job that is gone. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const BOARD = "01010101-aaaa-4aaa-aaaa-010101010101";
const ID = "11010101-bbbb-4bbb-bbbb-010101010101";
const URL_OF = `https://recruiting2.ultipro.com/acme/JobBoard/${BOARD}/OpportunityDetail?opportunityId=${ID}`;
const POSTED = new Date(Date.now() - 2 * 3_600_000).toISOString();
const PLACE = { LocalizedName: "US - Remote", LocalizedDescription: null, Address: { City: null } };

const shell = (script: string) =>
  `<html><head><title></title></head><body><a href="/acme/JobBoard/${BOARD}/">Jobs</a>${" ".repeat(70_000)}<script>${script}</script></body></html>`;
const page = (extra: object = {}) =>
  shell(
    `var opportunity = new US.Opportunity.CandidateOpportunityDetail(${JSON.stringify({
      Id: ID,
      Title: "QA Engineer; Platform (II)",
      Locations: [PLACE],
      PostedDate: "2020-01-01T00:00:00Z",
      Description: "<p>Test things. The salary is $100,000 - $120,000 per year.</p>",
      JobBoardMemberships: [{ JobBoardId: BOARD, ExternalPostedDate: POSTED }],
      OpportunityIsClosed: false,
      ...extra,
    })});`,
  );
const serve = (body: string) => {
  globalThis.fetch = (async () => new Response(body)) as typeof fetch;
};

test("an UltiPro link verifies with its title, place, pay and this board's date", async () => {
  serve(page());
  const { jobs, rejected } = await verifyJobs({ urls: [URL_OF], freshness_hours: 24 });
  assert.deepEqual(rejected, []);
  const [job] = jobs;
  assert.equal(job?.title, "QA Engineer; Platform (II)");
  assert.equal(job?.location, "US - Remote");
  assert.equal(job?.remote, true);
  assert.equal(job?.posted_at, POSTED);
  assert.equal(job?.freshness_confidence, "high");
  assert.match(job?.salary ?? "", /100,000/);
  assert.equal(job?.link_status, "confirmed");
});

for (const [name, body] of [
  ["the page no longer holds it", shell("var x = 1;")],
  ["the page marks it closed", page({ OpportunityIsClosed: true })],
] as const) {
  test(`an UltiPro posting is dead when ${name}`, async () => {
    serve(body);
    assert.equal((await checkLiveness(URL_OF, "QA Engineer")).live, false);
    const { jobs, rejected } = await verifyJobs({ urls: [URL_OF], freshness_hours: 24 });
    assert.equal(jobs.length, 0);
    assert.match(rejected[0]?.reason ?? "", /the posting is gone/);
  });
}

test("an unrecognised page on an UltiPro link is not proof the posting is gone", async () => {
  serve("<html><body>Checking your browser</body></html>");
  const verdict = await checkLiveness(URL_OF, "QA Engineer");
  assert.deepEqual([verdict.live, verdict.blocked], [true, true]);
});

test("an UltiPro board keeps the place its listing names", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      opportunities: [{ Id: ID, Title: "QA Engineer", PostedDate: POSTED, Locations: [PLACE] }],
    })) as typeof fetch;
  const result = await expandBoards({ boards: [{ source: "ultipro", token: `acme/${BOARD}` }], defer_salary: true });
  assert.equal(result.jobs[0]?.location, "US - Remote");
  assert.equal(result.jobs[0]?.remote, true);
});
