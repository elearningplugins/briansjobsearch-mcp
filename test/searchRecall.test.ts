import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { adjacentRoles, queryRoles, widenRoles } from "../src/core/roleSynonyms.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { slugMatchesRole } from "../src/core/wellfound.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { RECALL_SEARCHES, matchingIds, recallPaths } from "./helpers/recallSearches.js";
import { urlOf } from "./helpers/urlOf.js";

/** Whether a smarter search finds fewer jobs: recall on a snapshot of real posting titles, and jobs it has been taught to find. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

// The fixtures sit in the source tree, beside the compiled tests' source.
const FIXTURE = new URL("../../test/fixtures/recall/", import.meta.url);
const { postings } = JSON.parse(readFileSync(new URL("postings.json", FIXTURE), "utf8")) as {
  postings: Array<{ id: string; title: string }>;
};
const baseline = JSON.parse(readFileSync(new URL("baseline.json", FIXTURE), "utf8")) as Record<string, string[]>;
const titleOf = new Map(postings.map((posting) => [posting.id, posting.title]));

test("every search keeps every posting its baseline matched, on both paths", (t) => {
  const losses: string[] = [];
  for (const [name, { roles, breadth }] of Object.entries(RECALL_SEARCHES)) {
    for (const [path, widened] of Object.entries(recallPaths(roles, breadth))) {
      const key = `${name} / ${path}`;
      const expected = baseline[key];
      assert.ok(expected, `${key} has no baseline; run scripts/update-recall-baseline.mjs`);
      const current = matchingIds(postings, widened);
      const lost = expected.filter((id) => !current.has(id));
      const added = [...current].filter((id) => !expected.includes(id)).length;
      t.diagnostic(`${key}: baseline ${expected.length}, now ${current.size}, added ${added}, lost ${lost.length}`);
      losses.push(...lost.map((id) => `${key} → ${titleOf.get(id)}`));
    }
  }
  assert.deepEqual(losses, [], "run scripts/update-recall-baseline.mjs and review each loss if it is intended");
});

test("adding a role to a search never loses a posting the smaller search found", () => {
  const steps = [["QA Engineer"], ["SDET"], ["QA Manager"], ["QA Lead"], ["Test Engineer"], ["Head of QA"]];
  for (const path of ["expand_boards", "sweep"]) {
    let roles: string[] = [];
    let before = new Set<string>();
    for (const step of steps) {
      roles = [...roles, ...step];
      const now = matchingIds(postings, recallPaths(roles)[path]!);
      const lost = [...before].filter((id) => !now.has(id)).map((id) => titleOf.get(id));
      assert.deepEqual(lost, [], `${path}: adding ${step[0]} to ${roles.slice(0, -1).join(" + ")}`);
      before = now;
    }
  }
  for (const [a, b] of [
    ["Software Engineer", "Engineering Manager"],
    ["Data Engineer", "Data Scientist"],
    ["Product Manager", "Product Designer"],
  ]) {
    const alone = matchingIds(postings, widenRoles([a!]));
    const both = matchingIds(postings, widenRoles([a!, b!]));
    assert.deepEqual(
      [...alone].filter((id) => !both.has(id)).map((id) => titleOf.get(id)),
      [],
      `${a} + ${b}`,
    );
    const asked = queryRoles(searchRolesForFullSweep([a!]), [a!]);
    const askedBoth = queryRoles(searchRolesForFullSweep([a!, b!]), [a!, b!]);
    assert.deepEqual(
      asked.filter((title) => !askedBoth.includes(title)),
      [],
      `${a} + ${b} queries`,
    );
  }
});

const EVIL_TWINS: Array<[string[], string, string]> = [
  [["Software Engineering Manager"], "Software Engineering Manager", "Software Engineering Recruiter"],
  [["QA Engineer"], "QA Engineering Lead", "QA Engineering Project Manager"],
  [["Product Manager"], "Head of Product", "Head of Product Marketing"],
  [["Software Engineer"], "Director of Engineering", "Director of Mechanical Engineering"],
  [["Data Engineer"], "Data Engineering Manager", "Data Engineering Recruiter"],
  [["QA Engineer"], "Software Tester", "Software Tester Recruiter"],
  [["QA Engineer"], "QA Engineer", "Sales Engineer – Qatar"],
  [["Product Designer"], "Product Designer", "Instructional Designer"],
  [["Data Scientist"], "Head of AI", "Head of People - AI Platform"],
];

test("each relevant title is found and its deceptively similar twin is not", () => {
  for (const [roles, wanted, twin] of EVIL_TWINS) {
    for (const [path, widened] of Object.entries(recallPaths(roles))) {
      assert.ok(titleMatches(wanted, widened), `${roles.join("/")} (${path}) should find ${wanted}`);
      assert.equal(titleMatches(twin, widened), false, `${roles.join("/")} (${path}) should leave out ${twin}`);
    }
  }
});

test("widening again and again stays in the family, keeps the roles, and settles", () => {
  const FAMILY = /\b(?:qa|quality|test|tester|testing|sdet|qe|sqa|automation|release)\b/i;
  let roles = ["QA Engineer"];
  const seen: number[] = [];
  for (let round = 0; round < 10; round++) {
    const next = widenRoles(roles);
    assert.ok(
      roles.every((role) => next.includes(role)),
      `round ${round} dropped a role`,
    );
    const keys = next.map((role) => role.toLowerCase());
    assert.equal(new Set(keys).size, keys.length, `round ${round} repeated a title`);
    const strays = next.filter((role) => !FAMILY.test(role));
    assert.deepEqual(strays, [], `round ${round} left the QA family`);
    assert.equal(titleMatches("Senior Software Engineer", next), false, `round ${round} reached software engineering`);
    seen.push(next.length);
    roles = next;
  }
  assert.equal(seen.at(-1), seen.at(-2), `the list never settled: ${seen.join(", ")}`);
  assert.deepEqual(
    adjacentRoles(["QA Engineer"]).filter((role) => !FAMILY.test(role)),
    [],
  );
});

/** Jobs the search has been taught to find, starting with issue #135; add each job found missing in use. */
const GOLDEN: Array<{ roles: string[]; title: string; slug: string }> = [
  { roles: ["QA Engineer"], title: "QA Lead - Social", slug: "qa-lead-social" },
  { roles: ["QA Engineer"], title: "QA Architect", slug: "qa-architect" },
  { roles: ["QA Engineer"], title: "SQA Developer II", slug: "sqa-developer-ii" },
  {
    roles: ["Test Engineer"],
    title: "AI Testing Engineer, Amazon Bedrock",
    slug: "ai-testing-engineer-amazon-bedrock",
  },
  { roles: ["QA Engineer"], title: "Head of QA Engineering", slug: "head-of-qa-engineering" },
  { roles: ["QA Engineer"], title: "Head of QA Engineering - Payments", slug: "head-of-qa-engineering-payments" },
  {
    roles: ["Software Engineering Manager"],
    title: "Team Lead, Software Engineering",
    slug: "team-lead-software-engineering",
  },
];

test("golden jobs match on every path that judges titles", () => {
  for (const { roles, title, slug } of GOLDEN) {
    for (const [path, widened] of Object.entries(recallPaths(roles))) {
      assert.ok(titleMatches(title, widened), `${title} (${path})`);
      assert.ok(slugMatchesRole(slug, widened), `${title} (Wellfound slug, ${path})`);
    }
    assert.ok(titleMatches(title, widenRoles(roles, "near")), `${title} (near)`);
  }
});

/** One Greenhouse board holding the golden titles and a decoy, all published an hour ago. */
function greenhouseBoard(titles: string[]): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(urlOf(input));
    if (url.hostname !== "boards-api.greenhouse.io") return new Response("{}", { status: 404 });
    if (/\/jobs\/\d/.test(url.pathname)) return Response.json({ content: "" });
    return Response.json({
      jobs: titles.map((title, i) => ({
        title,
        absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${i + 1}`,
        location: { name: "Remote" },
        first_published: new Date(Date.now() - 3600_000).toISOString(),
      })),
    });
  }) as typeof fetch;
}

test("golden jobs come back from expand_boards and from a catalog sweep", async () => {
  for (const { roles, title } of GOLDEN) {
    greenhouseBoard(["Senior Account Executive", title]);
    const expanded = await expandBoards({
      boards: [{ source: "greenhouse", token: "acme" }],
      roles,
      freshness_hours: 48,
    });
    assert.deepEqual(
      expanded.jobs.map((job) => job.title),
      [title],
      `expand_boards: ${title}`,
    );
    resetBoardCache();
    greenhouseBoard(["Senior Account Executive", title]);
    const swept = await catalogSweep({ roles: searchRolesForFullSweep(roles), freshness_hours: 48 }, [
      { source: "greenhouse", token: "acme" } as never,
    ]);
    assert.deepEqual(
      swept.jobs.map((job) => job.title),
      [title],
      `sweep: ${title}`,
    );
    resetBoardCache();
  }
});

test("golden jobs come back from vendor search", async () => {
  for (const { roles, title } of GOLDEN) {
    const result = await vendorSearch(
      { roles, freshness_hours: 24, limit: 0 },
      {
        fetch: async (raw: string) => {
          const url = new URL(raw);
          if (!url.hostname.includes("smartrecruiters") || url.searchParams.get("offset") !== "0") return { jobs: [] };
          return {
            content: [
              {
                name: title,
                applyUrl: "https://jobs.smartrecruiters.com/acme/1",
                releasedDate: new Date().toISOString(),
                company: { identifier: "acme", name: "Acme" },
                location: { remote: true },
              },
            ],
          };
        },
        now: () => Date.now(),
        record: () => {},
      },
    );
    assert.ok(
      result.jobs.some((job) => job.title === title),
      `${title}: ${result.jobs.map((job) => job.title).join(", ")}`,
    );
  }
});
