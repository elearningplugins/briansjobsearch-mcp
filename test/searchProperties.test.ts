import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { resetBoardCache } from "../src/core/boardCache.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { queryRoles, widenRoles } from "../src/core/roleSynonyms.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { urlOf } from "./helpers/urlOf.js";

/** Properties a search must keep whatever order, punctuation or widening it meets; fixed seeds make every failure reproducible. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const SEED = 135;
const TODAY = new Date().toISOString().slice(0, 10);
const OLD = new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10);

/** 99 stale widened matches and non-matches, and one fresh exact match. */
const POSTINGS = [
  ...Array.from({ length: 33 }, (_, i) => ({ id: `t${i}`, title: `QA Tester ${i}`, fresh: false })),
  ...Array.from({ length: 33 }, (_, i) => ({ id: `m${i}`, title: `Head of QA ${i}`, fresh: false })),
  ...Array.from({ length: 33 }, (_, i) => ({ id: `x${i}`, title: `Account Executive ${i}`, fresh: false })),
  { id: "perfect-match", title: "QA Engineer", fresh: true },
];

test("posting order does not decide whether an exact match survives a capped board", async () => {
  await fc.assert(
    fc.asyncProperty(fc.shuffledSubarray(POSTINGS, { minLength: POSTINGS.length }), async (shuffled) => {
      resetBoardCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = new URL(urlOf(input));
        if (url.pathname.endsWith("/list"))
          return Response.json({ result: shuffled.map((p) => ({ id: p.id, jobOpeningName: p.title })) });
        const posting = POSTINGS.find((p) => p.id === url.pathname.split("/").at(-2));
        return Response.json({ result: { jobOpening: { datePosted: posting?.fresh ? TODAY : OLD } } });
      }) as typeof fetch;
      const result = await expandBoards({
        boards: [{ source: "bamboohr", token: "acme" }],
        roles: ["QA Engineer"],
        freshness_hours: 48,
      });
      assert.ok(result.jobs.some((job) => job.title === "QA Engineer"));
    }),
    { seed: SEED, numRuns: 100 },
  );
});

const ROLE_POOL = [
  "QA Engineer",
  "SDET",
  "QA Manager",
  "QA Lead",
  "Test Engineer",
  "Software Engineer",
  "Data Engineer",
];
const TITLES = [
  "Head of QA Engineering - Payments",
  "QA Lead - Social",
  "Senior Software Engineer",
  "Director of Engineering",
  "Data Engineering Manager",
  "Software Engineering Recruiter",
  "QA Tester",
];

test("role order changes neither what matches nor what is queried", () => {
  fc.assert(
    fc.property(fc.subarray(ROLE_POOL, { minLength: 1 }), fc.infiniteStream(fc.nat()), (roles, ranks) => {
      const keyed = roles.map((role) => ({ role, rank: ranks.next().value as number }));
      const shuffled = keyed.sort((a, b) => a.rank - b.rank).map(({ role }) => role);
      const [a, b] = [widenRoles(roles), widenRoles(shuffled)];
      for (const title of TITLES) assert.equal(titleMatches(title, a), titleMatches(title, b), title);
      const queried = (list: string[]) => new Set(queryRoles(searchRolesForFullSweep(list), list));
      assert.deepEqual(queried(roles), queried(shuffled));
    }),
    { seed: SEED, numRuns: 100 },
  );
});

test("board order does not change which jobs expand_boards returns", async () => {
  const boards = ["alpha", "beta", "gamma", "delta"];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(urlOf(input));
    if (url.hostname !== "boards-api.greenhouse.io") return new Response("{}", { status: 404 });
    if (/\/jobs\/\d/.test(url.pathname)) return Response.json({ content: "" });
    const token = url.pathname.split("/")[3]!;
    return Response.json({
      jobs: ["QA Engineer", "QA Lead", "Account Executive"].map((title, i) => ({
        title: `${title} (${token})`,
        absolute_url: `https://job-boards.greenhouse.io/${token}/jobs/${i + 1}`,
        location: { name: "Remote" },
        first_published: new Date(Date.now() - 3600_000).toISOString(),
      })),
    });
  }) as typeof fetch;
  const titles = async (order: string[]) => {
    resetBoardCache();
    const result = await expandBoards({
      boards: order.map((token) => ({ source: "greenhouse" as const, token })),
      roles: ["QA Engineer"],
      freshness_hours: 48,
      limit: 0,
    });
    return result.jobs.map((job) => job.title).sort();
  };
  const expected = await titles(boards);
  assert.equal(expected.length, 8);
  await fc.assert(
    fc.asyncProperty(fc.shuffledSubarray(boards, { minLength: boards.length }), async (order) => {
      assert.deepEqual(await titles(order), expected);
    }),
    { seed: SEED, numRuns: 30 },
  );
});

test("vendor response order and page boundaries do not change which jobs come back", async () => {
  const stamp = new Date().toISOString();
  const all = Array.from({ length: 150 }, (_, i) => ({
    name: i % 3 ? `QA Engineer ${i}` : `QA Manager ${i}`,
    applyUrl: `https://jobs.smartrecruiters.com/co${i}/${i}`,
    releasedDate: stamp,
    company: { identifier: `co${i}`, name: `Company ${i}` },
    location: { remote: true },
  }));
  const run = async (order: typeof all, pageSize: number) => {
    const result = await vendorSearch(
      { roles: ["QA Engineer"], freshness_hours: 24, limit: 0 },
      {
        fetch: async (raw: string) => {
          const url = new URL(raw);
          if (!url.hostname.includes("smartrecruiters") || url.searchParams.get("keyword") !== "QA Engineer")
            return { jobs: [], content: [] };
          const page = Number(url.searchParams.get("offset") ?? 0) / 100;
          // Pages shorter than the platform's 100 move where a posting falls, and a short page still ends the results.
          const slice = order.slice(page * pageSize, (page + 1) * pageSize);
          return {
            content: page < 2 ? slice.concat(page === 0 && slice.length === pageSize ? pad(100 - pageSize) : []) : [],
          };
        },
        now: () => Date.now(),
        record: () => {},
      },
    );
    return new Set(result.jobs.map((job) => job.company));
  };
  const pad = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...all[0]!, applyUrl: `https://jobs.smartrecruiters.com/co0/0?pad=${i}` }));
  const expected = await run(all, 100);
  await fc.assert(
    fc.asyncProperty(fc.shuffledSubarray(all, { minLength: all.length }), async (order) => {
      assert.deepEqual(await run(order, 100), expected);
    }),
    { seed: SEED, numRuns: 30 },
  );
});

/** A role and a leadership title of its family, for every family that widens to leaders. */
const FAMILIES: Array<[string, string]> = [
  ["QA Engineer", "Head of QA Engineering"],
  ["Software Engineer", "Software Engineering Manager"],
  ["Data Engineer", "Data Engineering Manager"],
  ["Data Scientist", "Head of Data Science"],
  ["DevOps Engineer", "Head of Platform Engineering"],
  ["Product Manager", "Head of Product"],
  ["Product Designer", "Head of Design"],
];

const DECORATIONS = [
  "",
  " - Payments",
  " – Payments",
  " — Payments",
  " | Payments",
  ", Payments",
  " (Payments)",
  ": Payments",
  " / Payments",
  " [Remote]",
  " • Remote",
  " 🇺🇸",
];

test("a team, a place or a flag after the title never changes whether it matches", () => {
  const misses: string[] = [];
  for (const [role, title] of FAMILIES) {
    for (const [path, widened] of [
      ["expand_boards", widenRoles([role])],
      ["sweep", searchRolesForFullSweep([role])],
    ] as const) {
      for (const decoration of DECORATIONS) {
        if (!titleMatches(`${title}${decoration}`, widened)) misses.push(`${role} (${path}) → ${title}${decoration}`);
      }
    }
  }
  assert.deepEqual(misses, []);
});

test("generated decorations and letter case never change a match", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...FAMILIES),
      fc.constantFrom(" - ", " – ", " — ", " | ", ", ", " (", ": ", " / ", " [", " • "),
      fc.constantFrom("Payments", "Remote", "EMEA", "Growth Team", "Platform"),
      fc.boolean(),
      ([role, title], separator, tail, upper) => {
        const decorated = `${upper ? title.toUpperCase() : title}${separator}${tail}`;
        assert.ok(titleMatches(decorated, widenRoles([role])), decorated);
      },
    ),
    { seed: SEED, numRuns: 300 },
  );
});
