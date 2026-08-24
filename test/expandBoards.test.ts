import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { expandBoards, boardFromUrl, titleMatches } from "../src/core/expandBoards.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** Serves one Greenhouse board; records which URLs were requested. */
function stubGreenhouse(jobs: Array<{ title: string; hours: number }>) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seen.push(url);
    return {
      status: 200, ok: true, url,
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

test("board tokens are read from posting URLs of each supported ATS", () => {
  assert.deepEqual(boardFromUrl("https://job-boards.greenhouse.io/gympass/jobs/8733968002"), { source: "greenhouse", token: "gympass" });
  assert.deepEqual(boardFromUrl("https://boards.greenhouse.io/acme/jobs/1"), { source: "greenhouse", token: "acme" });
  assert.deepEqual(boardFromUrl("https://jobs.lever.co/sprucesystems/abc-def"), { source: "lever", token: "sprucesystems" });
  assert.deepEqual(boardFromUrl("https://jobs.ashbyhq.com/harvey/8d09-2528"), { source: "ashby", token: "harvey" });
});

test("an encoded board name is decoded", () => {
  assert.deepEqual(boardFromUrl("https://jobs.ashbyhq.com/The%20Zebra/abc"), { source: "ashby", token: "The Zebra" });
});

test("URLs from ATS platforms without a board API are ignored", () => {
  assert.equal(boardFromUrl("https://acme.myworkdayjobs.com/careers/job/123"), null);
  assert.equal(boardFromUrl("https://recruiting.paylocity.com/Recruiting/jobs/Apply/123"), null);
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

  assert.deepEqual(result.jobs.map((j) => j.title), ["Designer", "Product Manager"]);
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
  assert.deepEqual(result.jobs.map((j) => j.title), ["Senior Product Manager, Growth"]);
});

test("titleMatches needs all words present, in any order", () => {
  assert.equal(titleMatches("Senior Product Manager, Growth", ["product manager"]), true);
  assert.equal(titleMatches("Manager of Product", ["product manager"]), true);
  assert.equal(titleMatches("Product Designer", ["product manager"]), false);
  assert.equal(titleMatches("anything", []), true);
});

test("URLs with no supported board explain why, rather than failing silently", async () => {
  const result = await expandBoards({ urls: ["https://acme.myworkdayjobs.com/careers/job/1"] });
  assert.equal(result.jobs.length, 0);
  assert.match(result.warnings.join(" "), /Only those three publish a whole board/);
});

test("an undated posting is never presented as fresh", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => ({
    status: 200, ok: true, url: input.toString(),
    json: async () => ({ jobs: [{ title: "Mystery", company_name: "Acme", absolute_url: "https://x.test/a/b" }] }),
    text: async () => "",
  }) as Response) as typeof fetch;

  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"] });
  assert.equal(result.jobs.length, 0);
});

test("a board with nothing new says so", async () => {
  stubGreenhouse([{ title: "Old Role", hours: 500 }]);
  const result = await expandBoards({ urls: ["https://job-boards.greenhouse.io/acme/jobs/1"], freshness_hours: 24 });
  assert.equal(result.jobs.length, 0);
  assert.match(result.warnings.join(" "), /None of the 1 postings/);
});

test("the same role posted once per location is collapsed", async () => {
  // One role, three location-specific posting ids: distinct URLs, one job.
  globalThis.fetch = (async (input: RequestInfo | URL) => ({
    status: 200, ok: true, url: input.toString(),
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
