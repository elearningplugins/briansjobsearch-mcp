import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { urlOf } from "./helpers/urlOf.js";
import { expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { withDeadline } from "../src/core/deadline.js";
import { parseZohoDateOpened, zohoDay } from "../src/core/zoho.js";

// Issue #60: Zoho detail pages cost 924 MB in one sweep to date postings whose list rows often already carry Date_Opened.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

type Row = { title: string; id: string; opened?: string };

/** What a detail page does: state a day, answer with a status, or, as "drop" or "hang", drop the connection or never answer until the caller gives up. */
type Detail = string | number;

/** Serves Zoho portals by token, each with list rows carrying the given dates and detail pages behaving as `detail` says per id; records each detail page asked for. */
function stubPortals(portals: Record<string, { rows: Row[]; detail: Record<string, Detail> }>) {
  const details: string[] = [];
  const careersOf = (rows: Row[]) => {
    const list = rows.map((r) => ({
      Posting_Title: r.title,
      id: r.id,
      Publish: true,
      City: "Austin",
      Country: "United States",
      ...(r.opened !== undefined ? { Date_Opened: r.opened } : {}),
    }));
    return `<input type="hidden" value="${JSON.stringify(list).replace(/"/g, "&#34;")}" id="jobs">`;
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    // One portal answers for any host; several are told apart by subdomain.
    const named = Object.keys(portals);
    const portal = named.length === 1 ? portals[named[0]!]! : portals[new URL(url).hostname.split(".")[0]!]!;
    const id = url.match(/\/jobs\/careers\/(\d+)\//)?.[1];
    if (id) details.push(id);
    const stated = id ? portal.detail[id] : undefined;
    if (stated === "drop") throw new TypeError("fetch failed");
    if (stated === "hang")
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true }),
      );
    const status = typeof stated === "number" ? stated : 200;
    return {
      ok: status === 200,
      status,
      url,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () =>
        id ? (typeof stated === "string" ? `Date_Opened\\x22:\\x22${stated}\\x22` : "") : careersOf(portal.rows),
    } as unknown as Response;
  }) as typeof fetch;
  return details;
}

/** One portal under the token the test expands. */
function stubPortal(rows: Row[], detail: Record<string, Detail>, token = "portal") {
  return stubPortals({ [token]: { rows, detail } });
}

test("a calendar day is accepted, and an impossible or malformed one is not", () => {
  assert.equal(zohoDay("2026-12-19"), "2026-12-19T00:00:00.000Z");
  assert.equal(zohoDay(" 2026-12-19 "), "2026-12-19T00:00:00.000Z");
  for (const bad of [
    "2026-02-30",
    "2026-13-01",
    "2026-00-10",
    "2026-12-1",
    "Dec 19, 2026",
    "",
    null,
    20261219,
    "2026-12-19T10:00:00Z",
  ])
    assert.equal(zohoDay(bad), null, `${String(bad)} is not a day`);
  assert.equal(zohoDay("2024-02-29"), "2024-02-29T00:00:00.000Z", "a leap day is a day");
});

test("the detail-page parser rejects an impossible day the same way", () => {
  assert.equal(parseZohoDateOpened(`Date_Opened\\x22:\\x222026\\-02\\-30\\x22`), null);
  assert.equal(parseZohoDateOpened(`"Date_Opened":"2026-02-30"`), null);
  assert.equal(parseZohoDateOpened(`"Date_Opened":"2026-02-28"`), "2026-02-28T00:00:00.000Z");
});

test("a list row's own Date_Opened dates the posting without opening its detail page", async () => {
  const details = stubPortal(
    [
      { title: "QA Engineer", id: "101", opened: day(1) },
      { title: "QA Analyst", id: "102", opened: day(2) },
    ],
    {},
  );
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "listdated" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
  });
  assert.deepEqual(details, [], "no detail page was needed");
  assert.equal(result.jobs.length, 2);
  for (const job of result.jobs) {
    assert.ok(job.posted_at, "dated from the list");
    assert.equal(job.freshness_confidence, "medium", "a day, not a timestamp");
  }
});

test("a stale list date is rejected exactly as a stale detail date was", async () => {
  const details = stubPortal(
    [
      { title: "QA Engineer", id: "201", opened: day(40) },
      { title: "QA Lead", id: "202", opened: day(1) },
    ],
    {},
  );
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "listdatedstale" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
  });
  assert.deepEqual(details, []);
  assert.deepEqual(
    result.jobs.map((j) => j.title),
    ["QA Lead"],
  );
});

test("rows with a missing, malformed or impossible list date fall back to their detail page", async () => {
  const details = stubPortal(
    [
      { title: "QA Engineer", id: "301", opened: day(1) },
      { title: "QA Analyst", id: "302" },
      { title: "QA Tester", id: "303", opened: "2026-02-30" },
      { title: "QA Lead", id: "304", opened: "yesterday" },
      { title: "QA Manager", id: "305" },
    ],
    { "302": day(2), "303": day(3), "304": day(1), "305": 404 },
  );
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "listmixed" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
    include_undated: true,
  });
  assert.deepEqual(details.sort(), ["302", "303", "304", "305"], "only the rows without a usable list date");
  const byTitle = new Map(result.jobs.map((j) => [j.title, j]));
  for (const title of ["QA Engineer", "QA Analyst", "QA Tester", "QA Lead"])
    assert.ok(byTitle.get(title)?.posted_at, title);
  assert.equal(byTitle.get("QA Manager")?.posted_at ?? null, null, "a refused detail page leaves the posting undated");
});

test("the detail-page cap is spent only on rows the list left undated", async () => {
  // 45 matches dated by the list and 10 not: all 10 are opened, and no cap warning, where the cap used to be spent on the first 40 matches.
  const rows: Row[] = [];
  for (let n = 0; n < 45; n++) rows.push({ title: `QA Engineer ${n}`, id: String(1000 + n), opened: day(1) });
  const detail: Record<string, string> = {};
  for (let n = 0; n < 10; n++) {
    rows.push({ title: `QA Analyst ${n}`, id: String(2000 + n) });
    detail[String(2000 + n)] = day(2);
  }
  const details = stubPortal(rows, detail);
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "listcap" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
    limit: 100,
  });
  assert.equal(details.length, 10);
  assert.equal(result.jobs.length, 55);
  assert.ok(!result.warnings.some((w) => /dated the first/.test(w)), result.warnings.join("; "));
});

test("past the cap, the warning counts only the rows still needing a detail page", async () => {
  const rows: Row[] = [];
  const detail: Record<string, string> = {};
  for (let n = 0; n < 5; n++) rows.push({ title: `QA Engineer ${n}`, id: String(3000 + n), opened: day(1) });
  for (let n = 0; n < 50; n++) {
    rows.push({ title: `QA Analyst ${n}`, id: String(4000 + n) });
    detail[String(4000 + n)] = day(2);
  }
  const details = stubPortal(rows, detail);
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "listcapwarn" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
    limit: 100,
  });
  assert.equal(details.length, 40);
  assert.ok(
    result.warnings.some((w) => /dated the first 40 of 50 undated matching Zoho postings/.test(w)),
    result.warnings.join("; "),
  );
});

/** 40 matches the list dates and one it does not, whose detail page then fails as `failure` says. */
function fortyAndOne(failure: Detail): { rows: Row[]; detail: Record<string, Detail> } {
  const rows: Row[] = [];
  for (let n = 0; n < 40; n++) rows.push({ title: `QA Engineer ${n}`, id: String(5000 + n), opened: day(1) });
  rows.push({ title: "QA Analyst", id: "5999" });
  return { rows, detail: { "5999": failure } };
}

for (const [label, failure] of [
  ["answers 429", 429],
  ["fails with 503", 503],
  ["drops the connection", "drop"],
] as const) {
  test(`a detail page that ${label} leaves its posting undated and costs no other row`, async () => {
    const healthy: Row[] = [{ title: "QA Lead", id: "6001", opened: day(2) }];
    stubPortals({ failing: fortyAndOne(failure), healthy: { rows: healthy, detail: {} } });
    const result = await expandBoards({
      boards: [
        { source: "zoho", token: "failing" },
        { source: "zoho", token: "healthy" },
      ],
      roles: ["QA"],
      freshness_hours: 24 * 7,
      defer_salary: true,
      limit: 100,
    });
    const dated = result.jobs.filter((j) => j.posted_at).map((j) => j.title);
    assert.equal(dated.length, 41, `every dated row on both boards survives: ${result.warnings.join("; ")}`);
    assert.ok(dated.includes("QA Lead"), "the healthy board's row is kept");
    const analyst = result.jobs.find((j) => j.title === "QA Analyst");
    assert.equal(
      analyst?.posted_at ?? null,
      null,
      "the posting whose date could not be read is never presented as dated",
    );
    assert.ok(
      result.meta.boards.every((b) => b.reachable),
      "neither board is reported unreadable",
    );
  });
}

test("a refused Zoho detail page is reported as a refusal, not as a posting with no date", async () => {
  stubPortal(fortyAndOne(429).rows, fortyAndOne(429).detail);
  const result = await expandBoards({
    boards: [{ source: "zoho", token: "refusedone" }],
    roles: ["QA"],
    freshness_hours: 24 * 7,
    defer_salary: true,
    limit: 100,
  });
  assert.ok(
    result.warnings.some((w) => /refused/i.test(w)),
    `the refusal is said: ${result.warnings.join("; ")}`,
  );
});

test("a caller's deadline during a Zoho detail read still ends the expansion", async () => {
  stubPortal(fortyAndOne("hang").rows, fortyAndOne("hang").detail);
  const started = Date.now();
  const result = await withDeadline(300, () =>
    expandBoards({
      boards: [{ source: "zoho", token: "cutoff" }],
      roles: ["QA"],
      freshness_hours: 24 * 7,
      defer_salary: true,
      limit: 100,
    }),
  );
  assert.ok(Date.now() - started < 5_000, "it returns once the deadline passes");
  assert.ok(!result.jobs.some((j) => j.title === "QA Analyst"), "the unread posting is not presented as dated");
});
