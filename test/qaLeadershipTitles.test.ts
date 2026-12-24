import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { withDeadline } from "../src/core/deadline.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";

/** Findings from a QA manager's test in Claude Desktop: leadership titles missed on "of", widened to junior or non-QA roles, and Workday boards read only to 200 postings. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const LEADERSHIP_TITLES = [
  "Director, Quality Assurance",
  "Director of QA",
  "QA Director",
  "Head of Quality Engineering",
  "Senior Manager, Quality Engineering",
  "QA Engineering Manager",
  "Manager, Software Quality Assurance",
  "Sr. Manager, QA",
  "VP, Quality Engineering",
  "Quality Assurance Manager",
  "Director of Quality Assurance",
];

test("a role's small words are not required in the title", () => {
  assert.equal(titleMatches("Director, Quality Assurance", ["Director of Quality Assurance"]), true);
  assert.equal(titleMatches("VP, Quality Engineering", ["VP of Quality Engineering"]), true);
  assert.equal(titleMatches("Sales & Marketing Manager", ["Sales and Marketing Manager"]), true);
  assert.equal(titleMatches("Head of Sales and Marketing", ["Head of Sales & Marketing"]), true);
  // The words that carry meaning are still all required.
  assert.equal(titleMatches("Quality Assurance Analyst", ["Director of Quality Assurance"]), false);
  assert.equal(titleMatches("Director of Engineering", ["Director of Quality Assurance"]), false);
});

test("a QA leadership role widens to the other QA leadership titles", () => {
  for (const role of ["Director of Quality Assurance", "QA Manager", "Head of QA", "VP of Quality Engineering"]) {
    const roles = widenRoles([role], "near");
    for (const title of LEADERSHIP_TITLES) assert.equal(titleMatches(title, roles), true, `${role} → ${title}`);
  }
});

test("a QA leadership role does not widen to individual-contributor QA titles", () => {
  for (const role of ["Director of Quality Assurance", "QA Manager", "Head of QA"]) {
    for (const breadth of ["near", "broad"] as const) {
      const roles = widenRoles([role], breadth);
      for (const title of ["Senior QA Engineer", "QA Analyst", "SDET II", "Release Engineer"]) {
        assert.equal(titleMatches(title, roles), false, `${role} (${breadth}) → ${title}`);
      }
    }
  }
});

test("a QA lead is read both ways, since the title names a senior engineer as often as a manager", () => {
  const roles = widenRoles(["QA Lead"], "near");
  assert.equal(titleMatches("Senior QA Engineer", roles), true);
  assert.equal(titleMatches("QA Engineering Manager", roles), true);
});

test("a quality engineering manager does not widen into general engineering management", () => {
  for (const breadth of ["near", "broad"] as const) {
    const roles = widenRoles(["Quality Engineering Manager"], breadth);
    for (const title of [
      "Engineering Manager, Payments",
      "Director of Engineering",
      "VP of Engineering",
      "Technical Lead, Platform",
    ]) {
      assert.equal(titleMatches(title, roles), false, `${breadth} → ${title}`);
    }
    assert.equal(titleMatches("Head of Quality Engineering", roles), true);
  }
});

test("an individual-contributor QA search widens as before", () => {
  const roles = widenRoles(["QA Engineer"], "near");
  assert.equal(titleMatches("SDET II", roles), true);
  assert.equal(titleMatches("Quality Assurance Engineer", roles), true);
});

test("a Workday board is read past 200 postings", async () => {
  const total = 887;
  const posting = (i: number) => ({
    title: i === 850 ? "Director, Quality Assurance" : `Account Executive ${i}`,
    externalPath: `/job/US-Remote/R${i}`,
    locationsText: "Remote, USA",
    postedOn: "Posted Today",
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = url.includes("/job/")
      ? { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } }
      : (() => {
          const { offset } = JSON.parse(init?.body as string) as { offset: number };
          const rows = Array.from({ length: Math.max(0, Math.min(20, total - offset)) }, (_, k) => posting(offset + k));
          // Workday states the total on the first page only.
          return { total: offset === 0 ? total : 0, jobPostings: rows };
        })();
    return { status: 200, ok: true, url, json: async () => body, text: async () => "" } as Response;
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "workday", token: "acme.wd5/acme_careers" }],
    roles: ["Director of Quality Assurance"],
  });
  assert.deepEqual(
    result.jobs.map((job) => job.title),
    ["Director, Quality Assurance"],
  );
  assert.equal(result.meta.boards_partial ?? 0, 0, JSON.stringify(result.warnings));
});

test("a Workday board that refuses partway through is waited out and read to the end", async () => {
  process.env.BJS_WORKDAY_THROTTLE_WAIT_MS = "0";
  const total = 500;
  let refused = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/job/")) {
      const body = { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } };
      return { status: 200, ok: true, url, json: async () => body, text: async () => "" } as Response;
    }
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    // CrowdStrike's board refused the 11th quick page and answered again a minute later.
    if (offset === 200 && refused < 2) {
      refused++;
      return new Response("", { status: 429, headers: { "retry-after": "0" } });
    }
    const rows = Array.from({ length: Math.max(0, Math.min(20, total - offset)) }, (_, k) => ({
      title: offset + k === 480 ? "QA Manager" : `Mechanic ${offset + k}`,
      externalPath: `/job/US/R${offset + k}`,
      locationsText: "Austin, TX",
      postedOn: "Posted Today",
    }));
    return Response.json({ total: offset === 0 ? total : 0, jobPostings: rows });
  }) as typeof fetch;

  try {
    const result = await expandBoards({
      boards: [{ source: "workday", token: "strict.wd5/careers" }],
      roles: ["QA Manager"],
    });
    assert.equal(refused, 2);
    assert.equal(result.meta.postings_seen, total);
    assert.deepEqual(
      result.jobs.map((job) => job.title),
      ["QA Manager"],
    );
  } finally {
    delete process.env.BJS_WORKDAY_THROTTLE_WAIT_MS;
  }
});

test("a Workday board the time limit cuts short keeps the pages it read and says so", async () => {
  const total = 5_000;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/job/")) {
      const body = { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } };
      return { status: 200, ok: true, url, json: async () => body, text: async () => "" } as Response;
    }
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    // The first page answers at once, so the read always has something to keep; later pages take a while, and give up when the deadline does.
    if (offset > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        init?.signal?.addEventListener("abort", () => (clearTimeout(timer), reject(init.signal?.reason)));
      });
    }
    const rows = Array.from({ length: 20 }, (_, k) => ({
      title: offset + k === 3 ? "QA Manager" : `Mechanic ${offset + k}`,
      externalPath: `/job/US/R${offset + k}`,
      locationsText: "Austin, TX",
      postedOn: "Posted Today",
    }));
    return Response.json({ total: offset === 0 ? total : 0, jobPostings: rows });
  }) as typeof fetch;

  const result = await withDeadline(400, () =>
    expandBoards({
      boards: [{ source: "workday", token: "huge.wd5/careers" }],
      roles: ["QA Manager"],
      defer_salary: true,
    }),
  );
  assert.ok((result.meta.postings_seen ?? 0) >= 20, `seen ${result.meta.postings_seen}`);
  assert.equal(result.meta.boards_partial?.length, 1, JSON.stringify(result.warnings));
  assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /time limit.*of the 5000 postings/);
});

test("a Workday board that reports exactly 2,000 postings is called partial, since Workday lists no further", async () => {
  // Leidos reports 2,000 and answers every offset past it with its first page again.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/job/")) {
      const body = { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } };
      return { status: 200, ok: true, url, json: async () => body, text: async () => "" } as Response;
    }
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    const from = offset >= 2_000 ? 0 : offset;
    const rows = Array.from({ length: 20 }, (_, k) => ({
      title: `Mechanic ${from + k}`,
      externalPath: `/job/US/R${from + k}`,
      locationsText: "Reston, VA",
      postedOn: "Posted Today",
    }));
    return Response.json({ total: offset === 0 || offset >= 2_000 ? 2_000 : 0, jobPostings: rows });
  }) as typeof fetch;

  const result = await expandBoards({
    boards: [{ source: "workday", token: "leidos.wd5/external" }],
    roles: ["QA Manager"],
  });
  assert.equal(result.meta.postings_seen, 2_000);
  assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /at most 2,000/);
});

test("the Workday ceiling can be set, and a board past it is called partial", async () => {
  process.env.BJS_WORKDAY_MAX_POSTINGS = "100";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/job/")) {
      const body = { jobPostingInfo: { startDate: new Date().toISOString().slice(0, 10) } };
      return { status: 200, ok: true, url, json: async () => body, text: async () => "" } as Response;
    }
    const { offset } = JSON.parse(init?.body as string) as { offset: number };
    const rows = Array.from({ length: 20 }, (_, k) => ({
      title: `Mechanic ${offset + k}`,
      externalPath: `/job/US/R${offset + k}`,
      locationsText: "Austin, TX",
      postedOn: "Posted Today",
    }));
    return Response.json({ total: offset === 0 ? 18_414 : 0, jobPostings: rows });
  }) as typeof fetch;
  try {
    const result = await expandBoards({
      boards: [{ source: "workday", token: "cvshealth.wd1/careers" }],
      roles: ["QA Manager"],
    });
    assert.equal(result.meta.postings_seen, 100);
    assert.match(result.meta.boards_partial?.[0]?.reason ?? "", /of the 18414 postings/);
  } finally {
    delete process.env.BJS_WORKDAY_MAX_POSTINGS;
  }
});
