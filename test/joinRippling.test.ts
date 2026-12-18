import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expandBoards, parseJoinListing } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { urlOf } from "./helpers/urlOf.js";

// Staff review findings 7 and 14: JOIN's current pages carry no __NEXT_DATA__ and read as empty boards, and a Rippling detail page that refused the read looked like a posting the employer left undated.

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../test/fixtures/join/${name}`, import.meta.url)), "utf8");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/** Serves canned responses by URL; anything unlisted is a 404. */
function route(table: Record<string, { status?: number; body: string }>): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    seen.push(url);
    const hit = table[url] ?? { status: 404, body: "" };
    const status = hit.status ?? 200;
    return new Response(hit.body, { status, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  return seen;
}

const detail = (date: string) => fixture("job-detail.html").replaceAll("__DATE__", date);

test("the current JOIN listing markup parses, with its pagination", () => {
  const page = parseJoinListing(fixture("listing-page1.html"));
  assert.ok(page);
  assert.equal(page.items.length, 2);
  assert.equal(page.pageCount, 2);
  assert.equal(parseJoinListing("<html><body>Nothing we recognise</body></html>"), null);
});

test("the older __NEXT_DATA__ markup still parses", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: { initialState: { jobs: { items: [{ idParam: "1-a", title: "A" }], pagination: { pageCount: 1 } } } },
    },
  })}</script>`;
  assert.equal(parseJoinListing(html)?.items.length, 1);
});

test("a JOIN board on the current markup returns every page, dated from each job's own page", async () => {
  route({
    "https://join.com/companies/example": { body: fixture("listing-page1.html") },
    "https://join.com/companies/example?page=2": { body: fixture("listing-page2.html") },
    "https://join.com/companies/example/1001-backend-developer": { body: detail(hoursAgo(2)) },
    "https://join.com/companies/example/1002-qa-engineer": { body: detail(hoursAgo(5)) },
    "https://join.com/companies/example/1003-test-automation-engineer": { body: detail(hoursAgo(30)) },
  });
  const result = await expandBoards({ boards: [{ source: "join", token: "example" }], freshness_hours: 24 * 7 });
  assert.deepEqual(result.jobs.map((j) => j.title).sort(), [
    "Backend Developer (m/w/d)",
    "QA Engineer (m/w/d)",
    "Test Automation Engineer",
  ]);
  assert.ok(result.jobs.every((j) => j.posted_at && j.freshness_confidence === "high"));
  assert.equal(result.jobs.find((j) => j.title.startsWith("QA"))?.remote, true);
});

test("a JOIN board that answers with no listing payload is reported as unreadable markup, not as empty", async () => {
  route({ "https://join.com/companies/example": { body: "<html><body><h1>Jobs</h1></body></html>" } });
  const result = await expandBoards({ boards: [{ source: "join", token: "example" }], freshness_hours: 24 });
  const board = result.meta.boards.find((b) => b.token === "example");
  assert.equal(board?.reachable, false);
  assert.ok(
    result.warnings.some((w) => /could not parse|format/i.test(w) && /join/.test(w)),
    result.warnings.join(" | "),
  );
  assert.ok(!result.warnings.some((w) => /open but list no postings/.test(w)));
});

test("a JOIN board whose listing is genuinely empty is an empty board", async () => {
  const empty =
    '<script type="application/json" id="island-page-data">{"pageData":{"jobs":{"items":[],"pagination":{"page":1,"pageCount":1,"total":0}}}}</script>';
  route({ "https://join.com/companies/example": { body: empty } });
  const result = await expandBoards({ boards: [{ source: "join", token: "example" }], freshness_hours: 24 });
  assert.equal(result.meta.boards.find((b) => b.token === "example")?.reachable, true);
  assert.ok(result.warnings.some((w) => /open but list no postings/.test(w)));
});

/** A Rippling board of `n` jobs whose detail pages answer with `status`. */
function rippling(n: number, status: number) {
  const jobs = Array.from({ length: n }, (_, i) => ({
    uuid: `u${i}`,
    name: `QA Engineer ${i}`,
    url: `https://ats.rippling.com/acme/jobs/u${i}`,
    workLocation: { label: "Remote" },
  }));
  const table: Record<string, { status?: number; body: string }> = {
    "https://api.rippling.com/platform/api/ats/v1/board/acme/jobs": { body: JSON.stringify(jobs) },
  };
  for (const job of jobs) table[job.url] = { status, body: status === 200 ? "" : "<html>challenge</html>" };
  return route(table);
}

test("Rippling detail pages that refuse the read are reported as refused, not as postings without dates", async () => {
  rippling(3, 403);
  const result = await expandBoards({ boards: [{ source: "rippling", token: "acme" }], freshness_hours: 24 });
  assert.equal(result.jobs.length, 3, "undated postings are kept under the default policy");
  assert.ok(
    result.warnings.some((w) => /refused/i.test(w) && /rippling/i.test(w) && /3/.test(w)),
    result.warnings.join(" | "),
  );
  assert.ok(
    !result.warnings.some((w) => /3 posting\(s\) carry no date from their platform/.test(w)),
    result.warnings.join(" | "),
  );
});

test("after consistent refusals no further detail pages are requested", async () => {
  const seen = rippling(30, 403);
  await expandBoards({ boards: [{ source: "rippling", token: "acme" }], freshness_hours: 24 });
  const details = seen.filter((url) => url.startsWith("https://ats.rippling.com/"));
  assert.ok(details.length <= 6, `stopped early, but asked for ${details.length}`);
});
