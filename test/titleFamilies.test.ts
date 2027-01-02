import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { resetBoardCache } from "../src/core/boardCache.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import { expandBoards, titleMatches } from "../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../src/core/fullSweepRoles.js";
import { runPlanSearch } from "../src/core/planSearchRun.js";
import { RateLimitedError } from "../src/core/http.js";
import { queryRoles, widenRoles } from "../src/core/roleSynonyms.js";
import { vendorSearch } from "../src/core/vendorSearch.js";
import { discoverWellfound } from "../src/core/wellfound.js";
import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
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

/** Serves one Greenhouse board holding the given titles, all published an hour ago. */
function stub(titles: string[]): void {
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
}

/** Staff review of #290: managers kept to management, field words kept to the field's own jobs, other disciplines' leaders left out, and the outgoing queries kept to the titles that name the job. */

test("a management search in any family leaves out that family's individual contributors, at both breadths", () => {
  const cases: Array<[string, string]> = [
    ["Data Science Manager", "Junior AI Engineer"],
    ["Software Development Manager", "Junior Backend Engineer"],
    ["Design Manager", "Junior UX Designer"],
    ["DevOps Manager", "Junior Cloud Engineer"],
  ];
  for (const breadth of ["near", "broad"] as const) {
    for (const [role, title] of cases) {
      assert.equal(titleMatches(title, widenRoles([role], breadth)), false, `${role} (${breadth}) → ${title}`);
    }
    // A product manager leads no one, so the search still finds the other product manager titles.
    assert.equal(titleMatches("Technical Product Manager", widenRoles(["Product Manager"], breadth)), true, breadth);
  }
});

test("a field word counts only when the title is that field's own job or its leadership", () => {
  const cases: Array<[string, string]> = [
    ["Software Engineer", "Software Engineering Recruiter"],
    ["Software Engineer", "Software Engineering Program Manager"],
    ["Software Engineer", "Software Engineering Coordinator"],
    ["QA Engineer", "QA Engineering Project Manager"],
    ["Data Engineer", "Data Engineering Recruiter"],
  ];
  for (const [role, title] of cases) {
    assert.equal(titleMatches(title, [role]), false, `literal ${role} → ${title}`);
    assert.equal(titleMatches(title, widenRoles([role])), false, `widened ${role} → ${title}`);
  }
  for (const [role, title] of [
    ["QA Engineer", "Head of QA Engineering"],
    ["QA Engineer", "QA Engineering Manager, Payments"],
    ["Software Engineer", "Software Engineering Team Lead"],
    ["Test Engineer", "AI Testing Engineer, Amazon Bedrock"],
  ] as const) {
    assert.equal(titleMatches(title, [role]), true, `literal ${role} → ${title}`);
  }
});

test("a family's leadership titles leave out other disciplines' leaders, at near breadth too", () => {
  const cases: Array<[string, string]> = [
    ["Software Engineer", "Director of Mechanical Engineering"],
    ["Software Engineer", "Head of Civil Engineering"],
    ["Software Engineer", "VP of Manufacturing Engineering"],
    ["Product Designer", "Head of Instructional Design"],
    ["Product Designer", "Instructional Design Manager"],
  ];
  for (const breadth of ["near", "broad"] as const) {
    for (const [role, title] of cases) {
      assert.equal(titleMatches(title, widenRoles([role], breadth)), false, `${role} (${breadth}) → ${title}`);
    }
  }
});

/** The twelve titles a QA Engineer search queried before leadership and variant titles joined the matching list. */
const QA_QUERIES = [
  "QA Engineer",
  "QA Analyst",
  "QA Automation Engineer",
  "Quality Assurance Engineer",
  "Test Automation Engineer",
  "Software Engineer in Test",
  "Software Development Engineer in Test",
  "SDET",
  "Quality Engineer",
  "Test Engineer",
  "Automation Engineer",
  "Release Engineer",
];

test("outgoing queries keep to the titles that name the job, and a title the caller wrote is always queried", () => {
  assert.deepEqual(queryRoles(widenRoles(["QA Engineer"])), QA_QUERIES);
  assert.deepEqual(queryRoles(searchRolesForFullSweep(["QA Engineer"]), ["QA Engineer"]), QA_QUERIES);
  assert.ok(queryRoles(widenRoles(["QA Tester"]), ["QA Tester"]).includes("QA Tester"));
  // A leadership search queries its leadership titles, as it always has.
  assert.ok(queryRoles(widenRoles(["Head of QA"])).includes("Director of QA"));
});

test("a default QA Engineer vendor search queries every core title within its request budget", async () => {
  const queried = new Set<string>();
  const result = await vendorSearch(
    { roles: ["QA Engineer"], freshness_hours: 24 },
    {
      fetch: async (url: string) => {
        const params = new URL(url).searchParams;
        queried.add(params.get("query") ?? params.get("keyword") ?? "");
        return { content: [], jobs: [] };
      },
      now: () => Date.now(),
      record: () => {},
    },
  );
  assert.deepEqual([...queried].sort(), [...QA_QUERIES].sort());
  assert.equal(result.meta.exhausted, true);
});

test("a sweep's vendor search queries the core titles of the roles the caller asked for", async () => {
  const queried = new Set<string>();
  await vendorSearch(
    {
      roles: searchRolesForFullSweep(["QA Engineer"]),
      asked_roles: ["QA Engineer"],
      widen_roles: false,
      freshness_hours: 24,
      max_queries: 160,
    },
    {
      fetch: async (url: string) => {
        const params = new URL(url).searchParams;
        queried.add(params.get("query") ?? params.get("keyword") ?? "");
        return { content: [], jobs: [] };
      },
      now: () => Date.now(),
      record: () => {},
    },
  );
  assert.deepEqual([...queried].sort(), [...QA_QUERIES].sort());
});

test("Wellfound plans browse pages for the core titles only", async () => {
  const discovery = await discoverWellfound({
    roles: ["QA Engineer"],
    fetchPage: async (url) => {
      throw new RateLimitedError(url);
    },
  });
  assert.equal(discovery.planned, QA_QUERIES.length);
});

test("a QA plan's web searches and suggestions name the core titles, not the match-only ones", () => {
  const plan = runPlanSearch(
    { roles: ["QA Engineer"], sources: ["ashby"], full_sweep: true },
    { catalog: [], startFullSweep: () => ({ id: "s", status: "running" }) },
  );
  const searched = JSON.stringify([...plan.searches, ...plan.board_discovery]);
  for (const title of ["QA Manager", "Head of QA", "QA Tester"]) {
    assert.equal(plan.suggested_adjacent_roles.includes(title), false, title);
    assert.equal(searched.includes(title), false, title);
  }
  assert.ok(plan.suggested_adjacent_roles.includes("SDET"));
});

// Second review of #290: ways the widened list could return fewer jobs than main did.

test("a leadership search keeps querying its family's leadership titles, as main did", () => {
  for (const roles of [["QA Lead"], ["QA Engineer", "QA Manager"], ["Head of QA"]]) {
    const queried = queryRoles(searchRolesForFullSweep(roles), roles);
    for (const title of ["QA Manager", "Head of QA", "Director of QA", "Head of Quality Engineering"])
      assert.ok(queried.includes(title), `${roles.join("/")} → ${title}`);
  }
  assert.ok(
    queryRoles(widenRoles(["Software Engineering Lead"]), ["Software Engineering Lead"]).includes(
      "Head of Engineering",
    ),
  );
});

test("Wellfound hands on postings for the core titles before the ones only a widened title matched", async () => {
  const loose = Array.from({ length: 12 }, (_, i) => `/jobs/${i + 1}-qa-operations-coordinator-${i}`);
  const html = [...loose, "/jobs/99-qa-engineer"].map((path) => `<a href="${path}">x</a>`).join("");
  const discovery = await discoverWellfound({
    roles: ["QA Engineer"],
    max_pages: 1,
    fetchPage: async () => new Response(html, { status: 200 }),
  });
  assert.ok(
    discovery.urls.slice(0, 12).some((url) => url.endsWith("/jobs/99-qa-engineer")),
    discovery.urls.join("\n"),
  );
});

test("sweeps that query different titles are not merged, even when they match the same ones", () => {
  const store = new InMemorySweepStore({ startBurst: 5 });
  const never = () => new Promise<never>(() => {});
  const first = store.start(
    { roles: searchRolesForFullSweep(["QA Engineer"]), asked_roles: ["QA Engineer"] } as never,
    never as never,
  );
  const second = store.start(
    { roles: searchRolesForFullSweep(["QA Tester"]), asked_roles: ["QA Tester"] } as never,
    never as never,
  );
  assert.notEqual(first.id, second.id);
});

test("an engineering manager search finds the team lead of the same team", () => {
  for (const [path, widened] of bothPaths(["Software Engineering Manager"])) {
    for (const title of ["Software Engineering Team Lead (Fincore)", "Team Lead, Software Engineering"])
      assert.ok(titleMatches(title, widened), `${path} → ${title}`);
  }
});

test("a field word before a spaced hyphen counts as it does before a comma", () => {
  for (const [path, widened] of bothPaths(["QA Engineer", "Test Engineer"])) {
    for (const title of [
      "Head of QA Engineering - Payments",
      "AI Testing Engineer - Amazon Bedrock",
      "Head of QA Engineering – Payments",
    ])
      assert.ok(titleMatches(title, widened), `${path} → ${title}`);
  }
  assert.equal(titleMatches("QA Engineering Recruiter - Payments", widenRoles(["QA Engineer"])), false);
});

// Third review of #290: capped detail reads and mixed-family queries.

test("a capped BambooHR board dates the exact QA Engineer posting before widened matches", async () => {
  const listing = [
    ...Array.from({ length: 40 }, (_, i) => ({ id: String(i + 1), jobOpeningName: `QA Tester ${i + 1}` })),
    { id: "99", jobOpeningName: "QA Engineer (Remote)" },
  ];
  const details: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(urlOf(input));
    if (url.pathname.endsWith("/list")) return Response.json({ result: listing });
    const id = url.pathname.split("/").at(-2)!;
    details.push(id);
    return Response.json({ result: { jobOpening: { datePosted: new Date().toISOString().slice(0, 10) } } });
  }) as typeof fetch;
  const result = await expandBoards({
    urls: ["https://acme.bamboohr.com/careers"],
    roles: ["QA Engineer"],
    freshness_hours: 48,
  });
  assert.ok(details.includes("99"), `read ${details.length} details without the exact posting`);
  assert.ok(result.jobs.some((job) => job.title === "QA Engineer (Remote)"));
});

test("a mixed search keeps the queries each family it names asks for", () => {
  const roles = ["Software Engineer", "Engineering Manager"];
  const queried = queryRoles(searchRolesForFullSweep(roles), roles);
  for (const title of [
    "Director of Engineering",
    "Head of Engineering",
    "VP of Engineering",
    "Software Engineering Manager",
  ])
    assert.ok(queried.includes(title), title);
});

test("recruiting as the product or team a job works on does not make the job a recruiter's", () => {
  const cases: Array<[string, string]> = [
    ["Software Engineer, Recruiting Platform", "Software Engineer"],
    ["QA Engineer – Recruiting Tools", "QA Engineer"],
    ["Product Manager, Recruiting Platform", "Product Manager"],
    ["Data Engineer - Recruiting Analytics", "Data Engineer"],
    ["Senior Software Engineer - Recruiting", "Software Engineer"],
    ["Recruiting Platform Engineer", "Platform Engineer"],
  ];
  for (const [title, role] of cases) assert.ok(titleMatches(title, widenRoles([role])), `${title} for ${role}`);
});

test("a recruiter for a role is still not that role, wherever the title names the occupation", () => {
  const cases: Array<[string, string]> = [
    ["Technical Recruiter, Software Engineering", "Software Engineer"],
    ["Software Tester Recruiter", "Software Tester"],
    ["Recruiting Manager, Engineering", "Engineering Manager"],
    ["Remote - Technical Recruiter (Software Engineering)", "Software Engineer"],
    ["QA Engineering Recruiter II", "QA Engineer"],
    ["Software Engineering Sourcer", "Software Engineer"],
  ];
  for (const [title, role] of cases) assert.ok(!titleMatches(title, widenRoles([role])), `${title} for ${role}`);
  assert.ok(titleMatches("Technical Recruiter, Software Engineering", ["Technical Recruiter"]));
});

test("a QA management search finds QA engineering leadership at both breadths", () => {
  const titles = [
    "Head of QA Engineering",
    "Director of QA Engineering",
    "QA Engineering Director",
    "VP of QA Engineering",
  ];
  for (const role of ["QA Manager", "Head of QA", "QA Engineering Manager", "Director of QA", "QA Director"]) {
    for (const breadth of ["near", "broad"] as const) {
      const roles = widenRoles([role], breadth);
      for (const title of titles) assert.ok(titleMatches(title, roles), `${title} for ${role} (${breadth})`);
    }
  }
  assert.ok(titleMatches("Head of QA Engineering", ["Head of QA"]));
  assert.ok(!titleMatches("Head of Product Marketing", ["Head of Product"]));
  assert.ok(!titleMatches("Head of QA Engineering", widenRoles(["Head of Product"])));
});

test("a field word does not make another occupation in the title that field's job, in either order", () => {
  const cases: Array<[string, string]> = [
    ["Technical Program Manager, Software Engineering", "Software Engineer"],
    ["Technical Program Manager - Software Engineering", "Software Engineer"],
    ["Technical Program Manager (Software Engineering)", "Software Engineer"],
    ["Software Engineering - Technical Program Manager", "Software Engineer"],
    ["Project Manager - QA Engineering", "QA Engineer"],
    ["Project Manager, QA Engineering", "QA Engineer"],
    ["QA Engineering | Project Manager", "QA Engineer"],
    ["Head of People - AI Engineering", "Data Scientist"],
  ];
  for (const [title, role] of cases) {
    assert.ok(!titleMatches(title, widenRoles([role])), `${title} for ${role}, widened`);
    assert.ok(!titleMatches(title, [role]), `${title} for ${role}, as written`);
  }
  const still: Array<[string, string]> = [
    ["Head of QA Engineering - Payments", "QA Engineer"],
    ["Director - QA Engineering", "QA Engineer"],
    ["Senior Manager, QA Engineering", "QA Engineer"],
    ["Remote - QA Engineering Lead", "QA Engineer"],
    ["Software Engineering Team Lead", "Software Engineer"],
  ];
  for (const [title, role] of still) assert.ok(titleMatches(title, widenRoles([role])), `${title} for ${role}`);
});
