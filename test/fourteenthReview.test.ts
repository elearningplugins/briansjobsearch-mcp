import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { checkFlags, parseArgs } from "../src/cli/args.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { groupRequisitions } from "../src/core/dedupe.js";
import { locationJudge, parseLocation } from "../src/core/location.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import type { Job } from "../src/core/types.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { extractSalary } from "../src/enrich/salary.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user review of 0.4.23: bjs expand refusing --location, "United States" keeping jobs placed abroad in parentheses or lists, a pay ceiling cut to "$122", a Teamtailor job on the employer's own domain read as not remote, and one remote role listed once per city. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

test("every flag bjs help lists for expand is one expand accepts, --location included", () => {
  const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
  const help = spawnSync(process.execPath, [cli, "help"], { encoding: "utf8" }).stdout;
  const block = help.split("Options for `expand`:")[1]?.split("\n\n")[0] ?? "";
  const named = [...new Set(block.match(/--[a-z][a-z-]*/g) ?? [])];
  assert.ok(named.includes("--location"), block);
  for (const flag of named) {
    assert.doesNotThrow(() => checkFlags("expand", parseArgs([flag, "x"]).flags), flag);
  }
});

test("a United States search leaves out jobs placed abroad in parentheses or in a list of other countries", () => {
  const judge = locationJudge("United States")!;
  for (const abroad of [
    "Remote (Canada)",
    "Canada (Remote)",
    "Remote Ireland; Remote, United Kingdom",
    "Remote, Poland",
  ]) {
    assert.equal(judge(abroad, true), "abroad", abroad);
  }
  for (const kept of [
    "Remote (US or Canada)",
    "United States or Canada",
    "Remote (United States)",
    "New York, NY; London, UK",
  ]) {
    assert.equal(judge(kept, true), "match", kept);
  }
  assert.equal(judge("Remote", true), "possible");
  // How the job is worked, in parentheses, is not read as a place.
  assert.equal(parseLocation("Austin, TX (Hybrid)").display, "Austin, TX, United States");
  assert.equal(parseLocation("San Francisco, CA (On-site)").display, "San Francisco, CA, United States");
  assert.equal(parseLocation("Berlin (Remote)").display, "Berlin, Germany");
});

test("a pay ceiling with a group cut short is kept whole, never read as $122", () => {
  assert.equal(
    extractSalary(
      "The salary range for this position is $82,275 - $122,86\u00a0/ year. The hiring base salary range above",
    ),
    "$82,275 - $122,86 / year",
  );
  assert.equal(extractSalary("Salary: $120,000 - $140,000 per year"), "$120,000 - $140,000 per year");
});

test("verify_jobs reads a Teamtailor job on the employer's own domain from its feed", async () => {
  const link = "https://careers.memo.bank/jobs/8913164-frontend-engineer-h-f";
  const published = new Date(Date.now() - 3_600_000).toUTCString();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.endsWith("/jobs.rss")) {
      return new Response(
        `<?xml version="1.0"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>Memo Bank</title><item><title>Frontend Engineer (H/F)</title><description>Build our app.</description><pubDate>${published}</pubDate><link>${link}</link><remoteStatus>fully</remoteStatus></item></channel></rss>`,
      );
    }
    // The page itself never says how the job is worked.
    return new Response(
      '<html><head><title>Frontend Engineer (H/F) - Memo Bank</title><script src="https://assets-aws.teamtailor-cdn.com/x.js"></script></head><body>Build our app.</body></html>',
    );
  }) as typeof fetch;
  const result = await verifyJobs({ urls: [link], freshness_hours: 48 });
  assert.deepEqual(
    result.jobs.map((job) => [job.title, job.company, job.remote, job.workplace]),
    [["Frontend Engineer (H/F)", "Memo Bank", true, "remote"]],
    JSON.stringify(result.rejected),
  );
});

test("a remote role posted once per city with the same pay on the same day is one row that links every city", () => {
  const base = {
    company: "LawnStarter",
    title: "Lead Product Manager, AI Agents",
    remote: true,
    salary: "$170,000 to $225,000",
    posted_at: "2026-12-16",
    freshness_confidence: "medium",
    source: "workable",
    snippet: "",
  } as const;
  const city = (id: string, location: string, extra: Partial<Job> = {}): Job =>
    ({ ...base, id, location, apply_url: `https://jobs.workable.com/view/${id}`, ...extra }) as Job;
  const rows = groupRequisitions([
    city("a", "Chicago, Illinois, United States"),
    city("b", "Austin, Texas, United States", { title: "Lead Product Manager, AI Agents." }),
    city("c", "Seattle, Washington, United States"),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.alternate_urls?.length, 2);
  // Different pay, or an office job, may be a different opening, so each keeps its own row.
  assert.equal(groupRequisitions([city("a", "Chicago"), city("b", "Austin", { salary: "$120,000" })]).length, 2);
  assert.equal(
    groupRequisitions([city("a", "Chicago", { remote: false }), city("b", "Austin", { remote: false })]).length,
    2,
  );
});
