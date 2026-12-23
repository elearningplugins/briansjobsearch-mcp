import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { checkFlags, parseArgs } from "../src/cli/args.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { expandCareerPage } from "../src/core/careerPage.js";
import { groupRequisitions } from "../src/core/dedupe.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { locationJudge } from "../src/core/location.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import type { Job } from "../src/core/types.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { packageVersion } from "../src/version.js";
import { urlOf } from "./helpers/urlOf.js";

/** Findings from an end-user review of 0.4.24: verify cut to 25 without a word, per-city merging that hid a region, "KSA" passing country filters, a catalog row named "Company name", and three small CLI gaps. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const bjs = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input: "" });

const posting = (title: string, posted: string) =>
  `<html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    datePosted: posted,
    hiringOrganization: { "@type": "Organization", name: "Acme" },
    jobLocation: {
      "@type": "Place",
      address: { addressLocality: "Austin", addressRegion: "TX", addressCountry: "US" },
    },
    description: `${title} at Acme.`,
  })}</script></head><body>${title}</body></html>`;

test("verify_jobs says when its limit cut live postings, and the help names --limit for verify", async () => {
  const now = new Date().toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const id = urlOf(input).split("/").pop();
    return new Response(posting(`QA Engineer ${id}`, now), { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  const result = await verifyJobs({
    urls: ["https://acme.example/careers/1", "https://acme.example/careers/2", "https://acme.example/careers/3"],
    require_live: false,
    limit: 2,
  });
  assert.equal(result.jobs.length, 2);
  assert.ok(
    result.warnings.some((warning) => /Returned 2 of 3 live posting\(s\), the limit of 2/.test(warning)),
    result.warnings.join("\n"),
  );
  const help = bjs(["help"]).stdout;
  const block = help.split("Options for `verify`:")[1]?.split("\n\n")[0] ?? "";
  assert.match(block, /--limit <n>\s+Jobs returned\. Default 25, cap 100/);
  for (const flag of new Set(block.match(/--[a-z][a-z-]*/g) ?? [])) {
    assert.doesNotThrow(() => checkFlags("verify", parseArgs([flag, "x"]).flags), flag);
  }
});

test("a remote role merges across cities of one country only, so a region posted apart keeps its row", () => {
  const role = (id: string, location: string): Job =>
    ({
      id,
      company: "Resend",
      title: "Software Engineer",
      location,
      remote: true,
      salary: "$150,000 - $200,000",
      posted_at: "2026-12-20",
      freshness_confidence: "medium",
      source: "ashby",
      snippet: "",
      apply_url: `https://jobs.ashbyhq.com/resend/${id}`,
    }) as Job;
  assert.equal(groupRequisitions([role("a", "Americas"), role("b", "Europe")]).length, 2);
  assert.equal(groupRequisitions([role("a", "Zürich, Switzerland"), role("b", "San Francisco, CA")]).length, 2);
  const us = groupRequisitions([role("a", "Chicago, IL"), role("b", "Austin, TX")]);
  assert.equal(us.length, 1);
  assert.equal(us[0]!.alternate_urls?.length, 1);
});

test("KSA is Saudi Arabia, so it is abroad for a United States or United Kingdom search", () => {
  for (const wanted of ["United States", "United Kingdom"]) {
    assert.equal(locationJudge(wanted)!("Remote, KSA", true), "abroad", wanted);
  }
});

test("a board recorded under a form's placeholder is named from its token instead", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      jobs: [
        {
          id: "1",
          title: "Sr Software Engineer, Search",
          location: "Remote",
          isRemote: true,
          publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
          jobUrl: "https://jobs.ashbyhq.com/cribl/1",
        },
      ],
    })) as typeof fetch;
  const result = await expandBoards({
    boards: [{ source: "ashby", token: "cribl", name: "Company name" }],
    freshness_hours: 24,
  } as Parameters<typeof expandBoards>[0]);
  assert.equal(result.jobs[0]?.company, "Cribl");
});

test("a career page whose postings were all filtered out says why", async () => {
  globalThis.fetch = (async () =>
    new Response(posting("Line Cook", new Date().toISOString()), {
      headers: { "content-type": "text/html" },
    })) as typeof fetch;
  const result = await expandCareerPage("https://acme.example/careers", { roles: ["QA Engineer"], follow: false });
  assert.equal(result.jobs.length, 0);
  assert.ok(
    result.warnings.some((warning) =>
      /Read 1 posting\(s\).*none were kept: 1 did not match the roles asked for/.test(warning),
    ),
    result.warnings.join("\n"),
  );
});

test("bjs refuses a report window the report does not offer, and prints its version", () => {
  const report = bjs(["report", "--window", "99"]);
  assert.equal(report.status, 2);
  assert.match(report.stderr, /--window must be one of .*168.*got "99"/);
  for (const flag of ["--version", "-v", "version"]) {
    const run = bjs([flag]);
    assert.equal(run.status, 0, flag);
    assert.equal(run.stdout.trim(), packageVersion(), flag);
  }
});
