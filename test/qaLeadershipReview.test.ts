import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards, expandBoardsWithBudget, readPages, titleMatches } from "../src/core/expandBoards.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";

/** A review of the QA leadership and Workday fix: an unbounded expand_boards, waits that stall sweeps, comma titles naming another function, redundant manager titles, and two misreported partial reads. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

type Page = (offset: number, signal?: AbortSignal | null) => Promise<Response> | Response;

/** A fake Workday host: `page` answers each listing request, and posting pages give today's date. */
function workday(page: Page) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/job/"))
      return Response.json({ jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } });
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    return page(offset, init?.signal);
  }) as typeof fetch;
}

const rows = (from: number, count: number) =>
  Array.from({ length: count }, (_, k) => ({
    title: `Mechanic ${from + k}`,
    externalPath: `/job/US/R${from + k}`,
    locationsText: "Austin, TX",
    postedOn: "Posted Today",
  }));

test("expand_boards stops at its own time limit and returns the pages it read", async () => {
  process.env.BJS_EXPAND_BUDGET_MS = "300";
  workday(async (offset, signal) => {
    if (offset > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)));
      });
    }
    return Response.json({ total: offset === 0 ? 18_414 : 0, jobPostings: rows(offset, 20) });
  });
  try {
    const started = Date.now();
    const result = await expandBoardsWithBudget({
      boards: [{ source: "workday", token: "cvshealth.wd1/careers" }],
      roles: ["QA Manager"],
    });
    assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started}ms`);
    assert.ok((result.meta.postings_seen ?? 0) >= 20);
    assert.equal(result.meta.boards_partial?.length, 1);
  } finally {
    delete process.env.BJS_EXPAND_BUDGET_MS;
  }
});

test("a sweep, which retries refused boards itself, does not wait out a Workday refusal", async () => {
  process.env.BJS_WORKDAY_THROTTLE_WAIT_MS = "5000";
  workday((offset) =>
    offset >= 200
      ? new Response("", { status: 429, headers: { "retry-after": "0" } })
      : Response.json({ total: offset === 0 ? 500 : 0, jobPostings: rows(offset, 20) }),
  );
  const refused: string[] = [];
  try {
    const started = Date.now();
    await expandBoards({
      boards: [{ source: "workday", token: "strict.wd5/careers" }],
      roles: ["QA Manager"],
      onThrottled: (board) => refused.push(board.token),
    });
    assert.ok(Date.now() - started < 4_000, `took ${Date.now() - started}ms`);
    assert.deepEqual(refused, ["strict.wd5/careers"]);
  } finally {
    delete process.env.BJS_WORKDAY_THROTTLE_WAIT_MS;
  }
});

test("an engineering manager search does not match the head of another kind of engineering", () => {
  const roles = widenRoles(["Engineering Manager"], "near");
  for (const title of [
    "Director, Sales Engineering",
    "VP, Sales Engineering",
    "Head of Sales Engineering",
    "Director, Quality Engineering",
    "Director, Safety Engineering",
    "Manager, Engineering Safety",
  ]) {
    assert.equal(titleMatches(title, roles), false, title);
  }
  for (const title of [
    "Director, Software Engineering",
    "VP, Engineering",
    "Senior Engineering Manager",
    "Head of Engineering",
  ]) {
    assert.equal(titleMatches(title, roles), true, title);
  }
});

test("a manager role outside QA widens without the seniority variants it already matches", () => {
  assert.equal(widenRoles(["Product Manager"], "near").includes("Senior Product Manager"), false);
  assert.equal(widenRoles(["Senior Product Manager"], "near").includes("Product Manager"), false);
  assert.equal(widenRoles(["Engineering Manager"], "near").includes("Senior Engineering Manager"), false);
});

test("a Workday board that states no total and holds an exact number of pages is read in full", async () => {
  workday((offset) => Response.json({ jobPostings: rows(offset, Math.max(0, Math.min(20, 40 - offset))) }));
  const result = await expandBoards({
    boards: [{ source: "workday", token: "exact.wd5/careers" }],
    roles: ["QA Manager"],
  });
  assert.equal(result.meta.postings_seen, 40);
  assert.equal(result.meta.boards_partial?.length ?? 0, 0, JSON.stringify(result.meta.boards_partial));
});

test("a later page aborted by something other than the run's time limit is not blamed on the time limit", async () => {
  const read = await readPages<{ id: string }>(
    5,
    async (offset) => {
      if (offset > 0) throw Object.assign(new Error("request timed out"), { name: "AbortError" });
      return { rows: [{ id: "a" }, { id: "b" }], total: 4 };
    },
    (row) => row.id,
  );
  assert.equal(read?.rows.length, 2);
  assert.match(read?.stoppedBy ?? "", /could not be read/);
});

test("a product manager search keeps to product manager titles, and a product leader search to product leadership", () => {
  const manager = widenRoles(["Product Manager"], "broad");
  assert.equal(manager.includes("Director of Product"), false);
  assert.equal(manager.includes("Technical Product Manager"), true);
  const director = widenRoles(["Director of Product"], "broad");
  assert.equal(director.includes("Head of Product"), true);
  assert.equal(titleMatches("Senior Product Manager", director), false);
});

test("QA and Quality Assurance are the same words to the matcher, both ways", () => {
  const roles = widenRoles(["QA"], "near");
  for (const title of [
    "Director, QA",
    "Quality Assurance Engineer",
    "Financial Crimes Quality Assurance QA Analyst II",
    "Training and Quality Assurance Manager",
  ]) {
    assert.equal(titleMatches(title, roles), true, title);
  }
  assert.equal(titleMatches("Senior QA Manager", ["Quality Assurance Manager"]), true);
  assert.equal(titleMatches("Quality Assurance Manager", ["QA Manager"]), true);
  // "Quality" alone is not quality assurance.
  assert.equal(titleMatches("Quality Manager", ["QA Manager"]), false);
});
