import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { boardFromUrl, expandBoards } from "../src/core/expandBoards.js";
import { resetBoardCache } from "../src/core/boardCache.js";
import { gemBoardName } from "../src/core/gem.js";
import { verifyJobs } from "../src/core/verifyJobs.js";
import { resolveBoards } from "../src/core/resolveBoard.js";
import { atsToSource, careerUrl } from "../src/core/catalog.js";
import { getSource } from "../src/core/sources.js";
import { urlOf } from "./helpers/urlOf.js";

// Issue #134: Gem was search-only, so its boards were never read, its postings had no dates, closed postings verified as live, and the job title became the company.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const OPEN_ID = "am9icG9zdDpAAAAbbbbOPEN";
const OLD_ID = "am9icG9zdDpAAAAbbbbOLD";
const CLOSED_ID = "am9icG9zdDpAAAAbbbbGONE";
const OPEN_URL = `https://jobs.gem.com/spotnana/${OPEN_ID}`;
const OLD_URL = `https://jobs.gem.com/spotnana/${OLD_ID}`;

/** One posting as Gem's job board API states it. */
function post(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    absolute_url: `https://jobs.gem.com/spotnana/${id}`,
    content: "<p>Build things.</p>",
    content_plain: "Build things.",
    created_at: hoursAgo(3),
    first_published_at: hoursAgo(2),
    updated_at: hoursAgo(1),
    location: { name: "Remote, US" },
    location_type: "remote",
    employment_type: "full_time",
    departments: [],
    offices: [],
    ...extra,
  };
}

const LISTING = [
  post(OPEN_ID, "QA Engineer II"),
  // Published long ago and edited yesterday: only first_published_at dates it.
  post(OLD_ID, "Senior Frontend Engineer", {
    first_published_at: "2024-10-25T10:14:25.000Z",
    updated_at: hoursAgo(30),
    location: { name: "Bengaluru, India" },
    location_type: "hybrid",
  }),
  post("am9icG9zdDpAAAAbbbbONSITE", "Office Manager", {
    location: { name: "Palo Alto, CA" },
    location_type: "in_office",
  }),
];

const BOARD_PAGE = `<html><head><title>Spotnana Careers</title><meta property="og:title" content="Spotnana Careers"></head><body><div id="root"></div></body></html>`;
const POSTING_PAGE = (title: string) =>
  `<html><head><title>${title}</title><meta property="og:title" content="${title}"></head><body><div id="root"></div></body></html>`;

interface GemStub {
  listing?: unknown;
  boardPage?: string | null;
  posts?: Record<string, unknown>;
  pages?: Record<string, { status: number; body: string }>;
}

/** Serves Gem's API and pages from fixtures, and records every URL asked for. */
function stubGem(stub: GemStub): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    asked.push(url);
    const reply = (status: number, body: unknown, type = "application/json") =>
      ({
        status,
        ok: status >= 200 && status < 300,
        url,
        headers: new Headers({ "content-type": type }),
        text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
        json: async () => body,
      }) as Response;
    const api = url.match(/^https:\/\/api\.gem\.com\/job_board\/v0\/([^/]+)\/job_posts\/([^/?]*)/);
    if (api) {
      const [, board, id] = api;
      if (board === "unknown") return reply(404, { message: `Job board with vanity URL path ${board} not found` });
      if (!id) {
        if (stub.listing === "not json")
          return {
            ...reply(200, "<html>maintenance</html>"),
            json: async (): Promise<unknown> => JSON.parse("<html>") as unknown,
          } as Response;
        return reply(200, "listing" in stub ? stub.listing : LISTING);
      }
      const found =
        stub.posts && id in stub.posts
          ? stub.posts[id]
          : ((stub.listing ?? LISTING) as unknown[]).find((p) => (p as { id: string }).id === id);
      return found ? reply(200, found) : reply(404, { message: `Job post with ID ${id} not found` });
    }
    if (/^https:\/\/jobs\.gem\.com\/[^/]+\/?$/.test(url)) {
      return stub.boardPage === null
        ? reply(404, "", "text/html")
        : reply(200, stub.boardPage ?? BOARD_PAGE, "text/html");
    }
    const page = stub.pages?.[url];
    if (page) return reply(page.status, page.body, "text/html");
    if (url.startsWith("https://jobs.gem.com/spotnana/")) return reply(200, BOARD_PAGE, "text/html");
    return reply(404, "", "text/html");
  }) as typeof fetch;
  return asked;
}

test("a Gem posting or board link names its board", () => {
  assert.deepEqual(boardFromUrl(OPEN_URL), { source: "gem", token: "spotnana" });
  assert.deepEqual(boardFromUrl("https://jobs.gem.com/genesisdigital-co"), {
    source: "gem",
    token: "genesisdigital-co",
  });
  assert.equal(boardFromUrl("https://jobs.gem.com/"), null);
  assert.equal(boardFromUrl("https://www.gem.com/blog/hiring"), null);
});

test("Gem is an expandable, dated platform in the catalog and the source list", () => {
  assert.equal(atsToSource("gem"), "gem");
  assert.equal(
    careerUrl({ source: "gem", token: "spotnana" } as Parameters<typeof careerUrl>[0]),
    "https://jobs.gem.com/spotnana",
  );
  assert.equal(getSource("gem")?.structured, true);
});

test("a Gem board is read from its API with publish dates, places, workplaces and the employer's name", async () => {
  stubGem({});
  const result = await expandBoards({
    boards: [{ source: "gem", token: "spotnana" }],
    freshness_hours: 24 * 365 * 5,
    widen_roles: false,
  });
  const byTitle = new Map(result.jobs.map((job) => [job.title, job]));
  const qa = byTitle.get("QA Engineer II");
  assert.ok(qa, `postings: ${[...byTitle.keys()].join(", ")}`);
  assert.equal(qa!.company, "Spotnana");
  assert.equal(qa!.location, "Remote, US");
  assert.equal(qa!.workplace, "remote");
  assert.equal(qa!.remote, true);
  assert.equal(qa!.freshness_confidence, "high");
  assert.equal(qa!.apply_url, OPEN_URL);
  assert.equal(qa!.salary, null);
  assert.equal(qa!.source, "gem");

  const old = byTitle.get("Senior Frontend Engineer");
  assert.equal(old?.posted_at?.slice(0, 10), "2024-10-25");
  assert.equal(old?.workplace, "hybrid");
  assert.equal(old?.remote, false);
  assert.equal(byTitle.get("Office Manager")?.workplace, "onsite");
});

test("a fresh Gem posting is found and an old one edited yesterday is not", async () => {
  stubGem({});
  const result = await expandBoards({
    boards: [{ source: "gem", token: "spotnana" }],
    freshness_hours: 24,
    widen_roles: false,
  });
  const titles = result.jobs.map((job) => job.title);
  assert.ok(titles.includes("QA Engineer II"));
  assert.ok(!titles.includes("Senior Frontend Engineer"));
});

test("a Gem board whose page names no employer falls back to the board's name, never a job title", async () => {
  stubGem({ boardPage: null });
  const result = await expandBoards({
    boards: [{ source: "gem", token: "quiet-labs" }],
    freshness_hours: 24 * 365 * 5,
    widen_roles: false,
  });
  assert.ok(result.jobs.length > 0);
  for (const job of result.jobs) assert.equal(job.company, "Quiet Labs");
});

test("verify_jobs reads an open Gem posting from its API", async () => {
  stubGem({ pages: { [OPEN_URL]: { status: 200, body: POSTING_PAGE("QA Engineer II") } } });
  const result = await verifyJobs({ urls: [OPEN_URL], freshness_hours: 24, require_live: true });
  assert.equal(result.jobs.length, 1, JSON.stringify(result.rejected));
  const [job] = result.jobs;
  assert.equal(job!.title, "QA Engineer II");
  assert.equal(job!.company, "Spotnana");
  assert.equal(job!.location, "Remote, US");
  assert.equal(job!.workplace, "remote");
  assert.equal(job!.remote, true);
  assert.equal(job!.freshness_confidence, "high");
  assert.ok(job!.posted_at);
  assert.equal(job!.salary, null);
  assert.equal(job!.link_status, "confirmed");
});

test("verify_jobs rejects a Gem posting its API no longer has, though the page answers 200 with the board", async () => {
  const closed = `https://jobs.gem.com/spotnana/${CLOSED_ID}`;
  stubGem({ pages: { [closed]: { status: 200, body: BOARD_PAGE } } });
  const result = await verifyJobs({
    urls: [{ url: closed, title: "(Senior) QA Engineer - Web" }],
    freshness_hours: 0,
    require_live: true,
  });
  assert.equal(result.jobs.length, 0, JSON.stringify(result.jobs));
  assert.equal(result.rejected[0]?.url, closed);
  assert.match(result.rejected[0]?.reason ?? "", /gem|no longer|gone|closed/i);
});

test("verify_jobs rejects a Gem posting whose apply page is gone even though the API still lists it", async () => {
  stubGem({ pages: { [OLD_URL]: { status: 404, body: "" } } });
  const result = await verifyJobs({ urls: [OLD_URL], freshness_hours: 0, require_live: true });
  assert.equal(result.jobs.length, 0, JSON.stringify(result.jobs));
  assert.match(result.rejected[0]?.reason ?? "", /404|not live/);
});

test("a company name finds its Gem board and takes the employer's name from the board page", async () => {
  stubGem({});
  const resolved = await resolveBoards(["Spotnana"], ["gem"], []);
  assert.deepEqual(
    resolved.boards.map(({ source, token, name }) => ({ source, token, name })),
    [{ source: "gem", token: "spotnana", name: "Spotnana" }],
  );
});

for (const [label, listing] of [
  ["an error object", { error: "Internal error" }],
  ["null", null],
  ["a body that is not JSON", "not json"],
] as const) {
  test(`a Gem listing answered with ${label} is a board this version could not parse, not an empty one`, async () => {
    stubGem({ listing });
    const token = `unparsed-${label.replace(/\W+/g, "-")}`;
    const result = await expandBoards({ boards: [{ source: "gem", token }], freshness_hours: 24 * 7 });
    assert.deepEqual(result.jobs, []);
    assert.ok(
      result.warnings.some((w) => /could not parse/.test(w) && w.includes(token)),
      result.warnings.join("\n"),
    );
  });
}

test("a Gem board's name that could not be read is asked again next time, not remembered as missing", async () => {
  const token = `flaky-name-${Date.now()}`;
  stubGem({ boardPage: null });
  assert.equal(await gemBoardName(token), "");
  stubGem({});
  assert.equal(await gemBoardName(token), "Spotnana");
});

test("simultaneous lookups of one Gem board's name share a single request", async () => {
  const token = `shared-name-${Date.now()}`;
  const asked = stubGem({});
  const names = await Promise.all([gemBoardName(token), gemBoardName(token), gemBoardName(token.toUpperCase())]);
  assert.deepEqual(names, ["Spotnana", "Spotnana", "Spotnana"]);
  assert.equal(asked.filter((url) => url.toLowerCase().endsWith(`/${token}`)).length, 1);
});

test("a remembered Gem board name is read again once it is a day old", async (t) => {
  const token = `aged-name-${Date.now()}`;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  stubGem({});
  assert.equal(await gemBoardName(token), "Spotnana");
  stubGem({ boardPage: "<html><head><title>Renamed Co Careers</title></head></html>" });
  assert.equal(await gemBoardName(token), "Spotnana", "a fresh name is reused");
  now += 25 * 3_600_000;
  assert.equal(await gemBoardName(token), "Renamed Co", "a day-old one is read again");
  resetBoardCache();
});
