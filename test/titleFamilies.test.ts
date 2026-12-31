import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { urlOf } from "./helpers/urlOf.js";

/** Issue #135: titles a sweep dropped because they named a lead, a manager, a tester or a field ("Engineering") rather than the searched role word for word. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
  resetBoardCache();
});

const QA_ROLES = ["QA Engineer", "Quality Assurance Engineer", "SDET", "Test Engineer", "QA Analyst"];

/** The roles a sweep matches against, and the roles expand_boards matches against, for the same request. */
function bothPaths(roles: string[]): Array<[string, string[]]> {
  return [
    ["sweep", searchRolesForFullSweep(roles)],
    ["expand_boards", widenRoles(roles)],
  ];
}

const FOUND: Array<[string[], string[]]> = [
  [
    QA_ROLES,
    [
      "QA Lead - Social",
      "QA Architect",
      "SQA Developer II",
      "AI Testing Engineer, Amazon Bedrock",
      "QA Practice Lead",
      "QA Manager",
      "QA Tester",
      "Manual QA Tester",
      "QA Specialist",
      "QA Engineering Manager",
      "Head of QA",
      "Test Lead",
      "Test Analyst",
      "Test Manager",
      "Software Test Analyst",
      "Software Tester",
      "Automation Tester",
      "Game Tester",
      "Quality Assurance Analyst",
      "Quality Assurance Specialist",
      "Quality Assurance Lead",
      "Director, Quality Engineering",
      "QE Engineer",
      "Head of QA Engineering",
      "Head of Quality Engineering",
      "Director of QA",
      "VP of Quality Engineering",
      "Quality Engineering Lead",
      "Mobile QA Engineer",
      "SDET II",
      "Performance Test Engineer",
    ],
  ],
  [["QA Engineer"], ["Head of QA Engineering", "QA Lead", "QA Manager", "Director of Quality Assurance"]],
  [["Product Manager"], ["Head of Product", "Director of Product Management", "VP, Product"]],
  [["Data Engineer"], ["Head of Data Engineering", "Data Engineering Manager", "Director of Data Engineering"]],
  [["Data Scientist"], ["Data Science Manager", "Head of Data Science"]],
  [
    ["DevOps Engineer"],
    ["Head of Platform Engineering", "DevOps Engineering Manager", "Platform Engineering Lead", "SRE Manager"],
  ],
  [
    ["Software Engineer"],
    [
      "Head of Engineering",
      "Director of Software Engineering",
      "Software Engineering Manager",
      "Senior Backend Developer",
    ],
  ],
  [["Product Designer"], ["Head of Design", "Design Manager", "Director of Product Design"]],
];

const LEFT_OUT: Array<[string[], string[]]> = [
  [
    QA_ROLES,
    ["Senior Software Engineer", "Software Engineer, Payments", "Platform Engineer", "Sales Engineer - Qatar"],
  ],
  [["Product Manager"], ["Product Marketing Manager", "Head of Sales", "Engineering Manager, Product"]],
  [["Data Engineer"], ["Director of Sales", "Head of Marketing", "Software Engineering Manager"]],
  [["Software Engineer"], ["Head of Sales Engineering", "Director, Quality Engineering", "Head of QA"]],
  [["Product Designer"], ["Instructional Designer", "Head of Engineering"]],
];

test("a search finds its family's titles that name a lead, a manager, a tester or the field", () => {
  const misses: string[] = [];
  for (const [roles, titles] of FOUND) {
    for (const [path, widened] of bothPaths(roles)) {
      for (const title of titles)
        if (!titleMatches(title, widened)) misses.push(`${roles.join("/")} (${path}) → ${title}`);
    }
  }
  assert.deepEqual(misses, []);
});

test("a search still leaves out other families' titles", () => {
  const strays: string[] = [];
  for (const [roles, titles] of LEFT_OUT) {
    for (const [path, widened] of bothPaths(roles)) {
      for (const title of titles)
        if (titleMatches(title, widened)) strays.push(`${roles.join("/")} (${path}) → ${title}`);
    }
  }
  assert.deepEqual(strays, []);
});

test("leadership titles reach an individual-contributor search at near breadth too", () => {
  for (const title of ["Head of QA Engineering", "QA Manager", "Director of Quality Engineering"]) {
    assert.equal(titleMatches(title, widenRoles(["QA Engineer"], "near")), true, title);
  }
});

test("leadership titles are left out when the caller excludes them", async () => {
  const result = await expandBoards({
    boards: [{ source: "greenhouse", token: "strongpointpartners" }],
    roles: ["QA Engineer"],
    exclude: ["Head of", "Director", "VP", "Manager"],
    ...stub(["Head of QA Engineering", "QA Manager", "Senior QA Engineer"]),
  });
  assert.deepEqual(
    result.jobs.map((job) => job.title),
    ["Senior QA Engineer"],
  );
});

test("leadership roles a caller lists are all kept", () => {
  for (const roles of [
    ["QA Lead", "Head of QA", "Director of QA"],
    ["Product Lead", "Head of Product", "VP of Product"],
  ]) {
    const widened = widenRoles(roles);
    for (const role of roles) assert.equal(widened.includes(role), true, role);
  }
});

test("a QA sweep returns the head of QA engineering and the QA lead, not the software engineer", async () => {
  stub(["Senior Software Engineer", "QA Lead - Social", "Head of QA Engineering"]);
  const result = await catalogSweep({ roles: searchRolesForFullSweep(["QA Engineer"]), freshness_hours: 48 }, [
    { source: "greenhouse", token: "strongpointpartners" } as never,
  ]);
  assert.deepEqual(result.jobs.map((job) => job.title).sort(), ["Head of QA Engineering", "QA Lead - Social"]);
});

/** Serves one Greenhouse board holding the given titles, all published an hour ago; returns nothing to spread. */
function stub(titles: string[]): Record<string, never> {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(urlOf(input));
    const greenhouse = url.hostname === "boards-api.greenhouse.io";
    if (greenhouse && /\/jobs\/\d/.test(url.pathname)) {
      return new Response(JSON.stringify({ content: "" }), { status: 200 });
    }
    if (greenhouse) {
      return new Response(
        JSON.stringify({
          jobs: titles.map((title, i) => ({
            title,
            absolute_url: `https://job-boards.greenhouse.io/strongpointpartners/jobs/${i + 1}`,
            location: { name: "Remote" },
            first_published: new Date(Date.now() - 3600_000).toISOString(),
          })),
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return {};
}
