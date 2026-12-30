import test from "node:test";
import assert from "node:assert/strict";

import {
  goHireCompanySlug,
  goHireNameSlug,
  parseGoHireSitemap,
  goHireBoardsToSkip,
  readdressGoHire,
} from "../src/core/gohire.js";

const SITEMAP = [
  "http://jobs.gohire.io/the-27th-parallel-10009483/social-media-manager-234754/",
  "http://jobs.gohire.io/a-and-b-tool-rentals-ltd-10001234/qa-manager-50600/",
  "http://jobs.gohire.io/a-and-b-tool-rentals-ltd-10001234/driver-50601/",
  "http://jobs.gohire.io/10011749/adn-ios-271535/",
  "",
].join("\n");

test("a board's company comes from its address, and a bare code names none", () => {
  assert.equal(goHireCompanySlug("the-27th-parallel-fivs9w8z"), "the-27th-parallel");
  assert.equal(goHireCompanySlug("FiVs9w8z"), null);
});

test("GoHire's sitemap gives each company's job titles, by the company part of its address", () => {
  const titles = parseGoHireSitemap(SITEMAP);
  assert.deepEqual(titles.get("the-27th-parallel"), ["social media manager"]);
  assert.deepEqual(titles.get("a-and-b-tool-rentals-ltd"), ["qa manager", "driver"]);
  assert.equal(titles.size, 2, "an address with no company name is left out");
});

/** A tester's sweep had 339 GoHire boards refused; most hold no job of the title searched for, which the sitemap shows in one request. */
test("only boards whose sitemap titles all miss are skipped; unknown boards are still read", () => {
  const titles = parseGoHireSitemap(SITEMAP);
  const skip = goHireBoardsToSkip(
    [
      { source: "gohire", token: "the-27th-parallel-fivs9w8z" },
      { source: "gohire", token: "a-and-b-tool-rentals-ltd-kxtuyvz0" },
      { source: "gohire", token: "FiVs9w8z" },
      { source: "gohire", token: "not-in-sitemap-abcd1234" },
      { source: "greenhouse", token: "the-27th-parallel-x" },
    ],
    titles,
    ["QA Manager"],
  );
  assert.deepEqual([...skip], ["gohire:the-27th-parallel-fivs9w8z"]);
});

test("the refresh learns each coded board's final address from one redirect, and stops when refused", async () => {
  const asked: string[] = [];
  const answers: Record<string, Response> = {
    "https://jobs.gohire.io/FiVs9w8z": new Response(null, {
      status: 301,
      headers: { location: "https://jobs.gohire.io/the-27th-parallel-fivs9w8z/" },
    }),
    "https://jobs.gohire.io/papcOTuX": new Response(null, {
      status: 301,
      headers: { location: "https://jobs.gohire.io/" },
    }),
    "https://jobs.gohire.io/KxTUyvz0": new Response("", { status: 429 }),
  };
  const fetcher = (async (url: string, init?: RequestInit) => {
    asked.push(url);
    assert.equal(init?.redirect, "manual");
    return answers[url] ?? new Response("", { status: 404 });
  }) as typeof fetch;
  const found = await readdressGoHire(["FiVs9w8z", "papcOTuX", "KxTUyvz0", "ywshxkNX", "tara-ai-wyqbsv6l"], {
    fetch: fetcher,
    pauseMs: 0,
    budgetMs: 60_000,
  });
  assert.deepEqual([...found.addresses], [["FiVs9w8z", "the-27th-parallel-fivs9w8z"]]);
  assert.equal(found.stoppedBy, "rate-limited");
  assert.deepEqual(asked, [
    "https://jobs.gohire.io/FiVs9w8z",
    "https://jobs.gohire.io/papcOTuX",
    "https://jobs.gohire.io/KxTUyvz0",
  ]);
});

test("a sweep opens only the GoHire boards the sitemap cannot rule out, and counts the rest as read", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const row = (source: string, token: string) => ({ source, token, name: token, industry: "", country: "" });
  const opened: string[] = [];
  const warnings: string[] = [];
  const result = await catalogSweep(
    { roles: ["QA Manager"], exhaustive: true },
    [
      row("gohire", "the-27th-parallel-fivs9w8z"),
      row("gohire", "a-and-b-tool-rentals-ltd-kxtuyvz0"),
      row("gohire", "FiVs9w8z"),
      row("greenhouse", "acme"),
    ] as never,
    {
      goHireSitemap: async () => SITEMAP,
      onWarning: (w) => warnings.push(w),
      expand: async ({ boards }) => {
        opened.push(...boards.map((b) => `${b.source}:${b.token}`));
        return { jobs: [], warnings: [], boards: boards.map((b) => ({ ...b, reachable: true })) };
      },
    },
  );
  assert.deepEqual(opened.sort(), ["gohire:FiVs9w8z", "gohire:a-and-b-tool-rentals-ltd-kxtuyvz0", "greenhouse:acme"]);
  assert.equal(result.meta.boards_read, 4);
  assert.ok(
    warnings.some((w) => /GoHire's job list showed no matching title at 1 GoHire board/.test(w)),
    warnings.join("\n"),
  );
});

test("a sweep whose sitemap cannot be read opens every GoHire board", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const opened: string[] = [];
  await catalogSweep(
    { roles: ["QA Manager"], exhaustive: true },
    [{ source: "gohire", token: "the-27th-parallel-fivs9w8z", name: "", industry: "", country: "" }] as never,
    {
      goHireSitemap: async () => null,
      expand: async ({ boards }) => {
        opened.push(...boards.map((b) => b.token));
        return { jobs: [], warnings: [] };
      },
    },
  );
  assert.deepEqual(opened, ["the-27th-parallel-fivs9w8z"]);
});

test("a GoHire board listed as its code and its address keeps the address, and the better name", async () => {
  const { tidyGoHireRows } = await import("../src/core/gohire.js");
  const row = (token: string, name: string, industry = "") => ({
    source: "gohire",
    token,
    name,
    industry,
    country: "",
  });
  const tidy = tidyGoHireRows([
    row("7DUtlRLJ", "Accelerate Agency", "marketing"),
    row("accelerate-agency-7dutlrlj", "Accelerate Agency 7dutlrlj"),
    row("akeo-evbtskxo", "Akeo Evbtskxo"),
    row("FiVs9w8z", "FiVs9w8z"),
    { source: "greenhouse", token: "acme-1", name: "Acme 1", industry: "", country: "" },
  ] as never);
  assert.deepEqual(
    tidy.map((r) => [r.source, r.token, r.name, r.industry]),
    [
      ["gohire", "accelerate-agency-7dutlrlj", "Accelerate Agency", "marketing"],
      ["gohire", "akeo-evbtskxo", "Akeo", ""],
      ["gohire", "FiVs9w8z", "FiVs9w8z", ""],
      ["greenhouse", "acme-1", "Acme 1", ""],
    ],
  );
});

test("a board stored under its full address is read in one request, with the slash GoHire serves it under", async (t) => {
  const { expandBoards } = await import("../src/core/expandBoards.js");
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  await expandBoards({ boards: [{ source: "gohire", token: "the-27th-parallel-fivs9w8z" }], max_age_ms: 0 } as never);
  assert.deepEqual(
    asked.filter((u) => u.includes("gohire")),
    ["https://jobs.gohire.io/the-27th-parallel-fivs9w8z/"],
  );
});

test("the minute-long CLI sample checks GoHire's job list too; find_jobs' 12-second sample does not", async () => {
  const { catalogSweep, CLI_SWEEP_BUDGET_MS } = await import("../src/core/catalogSweep.js");
  assert.equal(CLI_SWEEP_BUDGET_MS, 60_000);
  for (const [budget, asked] of [
    [CLI_SWEEP_BUDGET_MS, 1],
    [undefined, 0],
  ] as const) {
    let downloads = 0;
    await catalogSweep(
      { roles: ["QA Manager"], budget_ms: budget },
      [{ source: "gohire", token: "the-27th-parallel-fivs9w8z", name: "", industry: "", country: "" }] as never,
      {
        goHireSitemap: async () => {
          downloads++;
          return SITEMAP;
        },
        expand: async () => ({ jobs: [], warnings: [] }),
      },
    );
    assert.equal(downloads, asked, String(budget));
  }
});

/** 1,127 of the 1,902 boards stored by code alone carry a name that is the sitemap's company part, so their name places them before the refresh learns their address. */
test("a board stored by code is placed by its company name, unless that name is only the code or is shared", () => {
  const titles = parseGoHireSitemap(SITEMAP);
  const skip = goHireBoardsToSkip(
    [
      { source: "gohire", token: "FiVs9w8z", name: "The 27th Parallel" },
      { source: "gohire", token: "KxTUyvz0", name: "A & B Tool Rentals Ltd" },
      { source: "gohire", token: "ywshxkNX", name: "ywshxkNX" },
      { source: "gohire", token: "papcOTuX", name: "Café Crème" },
    ],
    titles,
    ["QA Manager"],
  );
  assert.deepEqual([...skip], ["gohire:FiVs9w8z"], "a name places a code board; A & B holds a QA Manager job");
  const shared = goHireBoardsToSkip(
    [
      { source: "gohire", token: "FiVs9w8z", name: "The 27th Parallel" },
      { source: "gohire", token: "Zz99Yy88", name: "The 27th Parallel" },
    ],
    titles,
    ["QA Manager"],
  );
  assert.equal(shared.size, 0, "two boards with one name could be either company, so both are read");
  assert.equal(goHireNameSlug("A & B Tool Rentals Ltd"), "a-and-b-tool-rentals-ltd");
  assert.equal(goHireNameSlug("Café Crème"), "cafe-creme");
});

/** Two shipped boards are both "Amplify" (Australia and the UK); a country filter left one in the slice, which then looked unique and was skipped unread. */
test("a name shared anywhere in the list places neither board, whatever the sweep's country or industry", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const catalog = [
    { source: "gohire", token: "uyQuVLk7", name: "Amplify", industry: "entertainment", country: "australia" },
    {
      source: "gohire",
      token: "F4aIawqC",
      name: "Amplify",
      industry: "marketing and advertising",
      country: "united kingdom",
    },
  ];
  const sitemap = "http://jobs.gohire.io/amplify-10000001/driver-1/\n";
  for (const filter of [{}, { country: "australia" }, { country: "united kingdom" }, { industry: "entertainment" }]) {
    const opened: string[] = [];
    await catalogSweep({ roles: ["QA Manager"], exhaustive: true, ...filter }, catalog as never, {
      goHireSitemap: async () => sitemap,
      expand: async ({ boards }) => {
        opened.push(...boards.map((b) => b.token));
        return { jobs: [], warnings: [] };
      },
    });
    assert.equal(opened.length, Object.keys(filter).length ? 1 : 2, JSON.stringify(filter));
  }
});

test("the sitemap download is cancelled with the sweep and runs under its deadline, and its time comes out of the budget", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const { currentDeadline } = await import("../src/core/deadline.js");
  const row = { source: "gohire", token: "the-27th-parallel-fivs9w8z", name: "", industry: "", country: "" };
  const controller = new AbortController();
  let seen: AbortSignal | undefined;
  await assert.rejects(
    catalogSweep({ roles: ["QA Manager"], exhaustive: true }, [row] as never, {
      signal: controller.signal,
      goHireSitemap: async () => {
        seen = currentDeadline();
        controller.abort(new Error("cancelled"));
        return null;
      },
      expand: async () => ({ jobs: [], warnings: [] }),
    }),
  );
  assert.equal(seen?.aborted, true, "the download's signal follows the sweep's");

  // A budgeted sweep's download runs under a deadline too, so a stalled host cannot hold the sweep past its budget.
  let budgeted: AbortSignal | undefined;
  let clock = 0;
  const opened: string[] = [];
  await catalogSweep(
    { roles: ["QA Manager"], budget_ms: 60_000 },
    [row, { ...row, source: "greenhouse", token: "acme" }] as never,
    {
      now: () => clock,
      goHireSitemap: async () => {
        budgeted = currentDeadline();
        clock += 61_000;
        return null;
      },
      expand: async ({ boards }) => {
        opened.push(...boards.map((b) => b.token));
        return { jobs: [], warnings: [] };
      },
    },
  );
  assert.ok(budgeted, "a budgeted download has a deadline");
  assert.deepEqual(opened, [], "a download that spent the budget leaves no time to open boards");
});

test("a page that fails counts only the boards it tried, not the GoHire boards the sitemap ruled out", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const result = await catalogSweep(
    { roles: ["QA Manager"], exhaustive: true },
    [
      { source: "gohire", token: "the-27th-parallel-fivs9w8z", name: "", industry: "", country: "" },
      { source: "greenhouse", token: "acme", name: "", industry: "", country: "" },
    ] as never,
    {
      goHireSitemap: async () => SITEMAP,
      expand: async () => {
        throw new Error("page broke");
      },
    },
  );
  assert.equal(result.meta.boards_failed, 1);
});

test("a failed page exports only the boards it tried as failed, never the GoHire boards the sitemap ruled out", async () => {
  const { catalogSweep } = await import("../src/core/catalogSweep.js");
  const result = await catalogSweep(
    { roles: ["QA Manager"], exhaustive: true },
    [
      { source: "gohire", token: "the-27th-parallel-fivs9w8z", name: "", industry: "", country: "" },
      { source: "greenhouse", token: "acme", name: "", industry: "", country: "" },
    ] as never,
    {
      goHireSitemap: async () => SITEMAP,
      expand: async () => {
        throw new Error("page broke");
      },
    },
  );
  assert.deepEqual(result.skipped, [{ source: "greenhouse", token: "acme", reason: "failed_page" }]);
});
