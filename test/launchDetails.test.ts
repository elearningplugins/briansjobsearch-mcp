import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { checkFlags, CliUsageError } from "../src/cli/args.js";
import { catalogBoards, shippedCatalog } from "../src/core/catalog.js";
import { expandBoards, BOARD_SOURCES } from "../src/core/expandBoards.js";
import { employerFromSiteName, catalogOracleEmployer } from "../src/core/oracle.js";
import { selectRoutes } from "../src/core/routeRegistry.js";
import { parseZohoField } from "../src/core/zoho.js";
import { enrich } from "../src/enrich/index.js";
import { parseOracleUrl } from "../src/enrich/oracle.js";
import { urlOf } from "./helpers/urlOf.js";

/** Launch QA report, data quality, next-step and CLI findings, with fixtures cut from the live pages it names. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hit = (url: string, source: string) => ({ url, title: "", snippet: "", source });
const serve = (answer: (url: string) => Response) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => answer(urlOf(input))) as typeof fetch;
};

const AKAMAI = "https://fa-extu-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/4451";
const oraclePage = () =>
  new Response(
    '<meta property="og:title" content="Engineer II (Storage &amp; Virtualization)"><meta property="og:site_name" content="Acme Career Site">',
  );

test("an Oracle posting keeps its date, place and real employer through verification", async () => {
  serve((url) =>
    url.includes("recruitingCEJobRequisitionDetails")
      ? Response.json({
          items: [
            {
              Title: "Engineer II (Storage & Virtualization)",
              ExternalPostedStartDate: "2026-12-18T00:52:38+00:00",
              PrimaryLocation: "United States",
              WorkplaceTypeCode: "ORA_REMOTE",
              WorkplaceType: "Remote",
            },
          ],
        })
      : oraclePage(),
  );
  const job = await enrich(hit(AKAMAI, "oracle"));
  assert.equal(job.posted_at, "2026-12-18T00:52:38.000Z");
  assert.equal(job.freshness_confidence, "high");
  assert.equal(job.company, "Akamai");
  assert.equal(job.location, "United States");
  assert.equal(job.workplace, "remote");
  assert.equal(job.title, "Engineer II (Storage & Virtualization)");
});

test("a refused or empty Oracle endpoint falls back to the page, decoded once", async () => {
  for (const answer of [() => new Response("", { status: 403 }), () => Response.json({ items: [] })]) {
    serve((url) => (url.includes("recruitingCEJobRequisitionDetails") ? answer() : oraclePage()));
    const job = await enrich(hit(AKAMAI, "oracle"));
    assert.equal(job.title, "Engineer II (Storage & Virtualization)");
    assert.equal(job.closed, undefined);
  }
});

test("an Oracle employer comes from the catalog or the site, never the server code", async () => {
  assert.equal(catalogOracleEmployer("fa-extu-saasfaprod1.fa.ocs.oraclecloud.com", "CX"), "Akamai");
  // This site's own row is only the server code, so a sibling site on the host answers.
  assert.equal(catalogOracleEmployer("fa-extu-saasfaprod1.fa.ocs.oraclecloud.com", "CX_1"), "Akamai");
  assert.equal(catalogOracleEmployer("zzzz.fa.us2.oraclecloud.com", "CX"), "");
  assert.equal(employerFromSiteName("ELCA Global Career site"), "ELCA");
  assert.equal(employerFromSiteName("Verisk Careers | Verisk"), "Verisk");
  assert.equal(employerFromSiteName("Digital Realty Global"), "Digital Realty Global");
  assert.equal(employerFromSiteName("Careers at Acme &amp; Co"), "Acme & Co");
  assert.equal(employerFromSiteName("Candidate Experience site (CX_1)"), "");

  serve((url) =>
    url.includes("hcmRestApi")
      ? Response.json({ items: [{ requisitionList: [{ Id: "7", Title: "QA Engineer", PostedDate: "2026-12-18" }] }] })
      : oraclePage(),
  );
  const board = { source: "oracle" as const, token: "zzzz.fa.us2.oraclecloud.com:CX" };
  const { jobs } = await expandBoards({ boards: [board], freshness_hours: 24 * 3650 });
  assert.equal(jobs[0]?.company, "Acme");
  assert.deepEqual(parseOracleUrl(AKAMAI), {
    host: "fa-extu-saasfaprod1.fa.ocs.oraclecloud.com",
    site: "CX",
    id: "4451",
  });
  assert.equal(parseOracleUrl("https://example.com/hcmUI/CandidateExperience/en/sites/CX/job/1"), null);
});

test("a Zoho posting on a regional host keeps its date, title and city", async () => {
  const record = String.raw`\x22Posting_Title\x22:\x22Python Developer \-R\x26D\x22,\x22City\x22:\x22Bengaluru\x22,\x22Country\x22:\x22India\x22,\x22Date_Opened\x22:\x222026\-12\-19\x22`;
  serve(
    () => new Response(`<meta property="og:title" content="BB Insights - Python Developer in Bengaluru">${record}`),
  );
  const job = await enrich(
    hit("https://bbinsight.zohorecruit.in/jobs/careers/54361000012648409/Python-Developer", "zoho"),
  );
  assert.equal(job.posted_at, "2026-12-19T00:00:00.000Z");
  assert.equal(job.title, "Python Developer -R&D");
  assert.equal(job.location, "Bengaluru, India");
  assert.equal(parseZohoField(record, "State"), "");
});

test("Paylocity's page date is read as the UTC time it is, and its hybrid label is kept", async () => {
  const ld = { "@type": "JobPosting", title: "Data Analyst", datePosted: "2026-12-18T00:34:10-06:00" };
  serve(
    () =>
      new Response(
        `Hybrid Remote   <span> &bull; </span><script type="application/ld+json">${JSON.stringify(ld)}</script>`,
      ),
  );
  const job = await enrich(hit("https://recruiting.paylocity.com/recruiting/jobs/Details/4743471", "paylocity"));
  // The board states 2026-12-17T18:34:08-06:00 for the same posting.
  assert.equal(job.posted_at, "2026-12-18T00:34:10.000Z");
  assert.equal(job.workplace, "hybrid");
  assert.equal(job.remote, false);
});

test("a Paylocity board tells hybrid from remote and states the real address", async () => {
  const row = (JobId: number, IndeedRemoteType: number) => ({
    JobId,
    JobTitle: `QA Engineer ${JobId}`,
    LocationName: "Rochester New York Location",
    PublishedDate: "2026-12-17T18:34:08-06:00",
    JobLocation: { City: "Rochester", State: "NY", Country: "USA" },
    IsRemote: true,
    IndeedRemoteType,
  });
  serve(() => new Response(`{"Jobs":${JSON.stringify([row(1, 1), row(2, 2)])},"x":1}`));
  const board = { source: "paylocity" as const, token: "0eed7c03-694e-454b-8e29-000000000001" };
  const { jobs } = await expandBoards({ boards: [board], freshness_hours: 24 * 3650 });
  assert.deepEqual(jobs.map((job) => [job.title, job.workplace, job.remote, job.location]).sort(), [
    ["QA Engineer 1", "hybrid", false, "Rochester, NY, USA"],
    ["QA Engineer 2", "remote", true, "Rochester, NY, USA"],
  ]);
});

test("a misspelled flag is refused with the one it resembles, and every real flag is accepted", () => {
  assert.throws(() => checkFlags("plan", { soruces: "ashby" }), /did you mean --sources\?/);
  assert.throws(() => checkFlags("verify", { roles: "QA" }), CliUsageError);
  assert.doesNotThrow(() => checkFlags("find", { roles: "QA", "catalog-budget": "1", json: true }));
  assert.doesNotThrow(() => checkFlags("sweep", { roles: "QA", all: true, offset: "0", concurrency: "4" }));
});

test("every platform a board can come from is a valid --sources value", () => {
  assert.deepEqual(selectRoutes([...BOARD_SOURCES]).unknown, []);
  assert.deepEqual(selectRoutes([...new Set(shippedCatalog().map((row) => row.source))]).unknown, []);
  assert.ok(catalogBoards({ sources: ["oracle"], limit: 1 }).total > 0);
});

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const bjs = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

test("the executable answers --help and refuses mistyped flags and platforms before searching", () => {
  for (const args of [["--help"], ["-h"], ["plan", "--help"]]) {
    const help = bjs(...args);
    assert.equal(help.status, 0, args.join(" "));
    assert.match(help.stdout, /Usage:/);
  }
  const flag = bjs("plan", "--roles", "Product Manager", "--soruces", "ashby");
  assert.equal(flag.status, 2);
  assert.match(flag.stderr, /did you mean --sources/);
  assert.equal(flag.stdout, "");
  const source = bjs("plan", "--roles", "Product Manager", "--sources", "asheby");
  assert.equal(source.status, 2);
  assert.match(source.stderr, /asheby, which is not a platform/);
});
