#!/usr/bin/env node
/**
 * Comprehensive benchmark of discovery paths in briansjobsearch-mcp for two
 * missed QA jobs (Aug 25 2026 run):
 *   - Second Nature Staff QA (Ashby, second-nature)
 *   - Embrace Senior QA Automation Engineer (Zoho)
 */
import { expandBoards, boardFromUrl } from "../dist/src/core/expandBoards.js";
import { resolveBoards } from "../dist/src/core/resolveBoard.js";
import { verifyJobs } from "../dist/src/core/verifyJobs.js";
import { findJobs } from "../dist/src/core/findJobs.js";
import { buildSearchPlan } from "../dist/src/core/searchPlan.js";
import { buildQueries } from "../dist/src/core/queries.js";
import { createProviderAsync } from "../dist/src/providers/index.js";
import { discoverWellfound } from "../dist/src/core/wellfound.js";
import { widenRoles } from "../dist/src/core/roleSynonyms.js";
import { httpText } from "../dist/src/core/http.js";
import { writeFileSync } from "node:fs";

const ROLES = [
  "QA Engineer",
  "Quality Assurance Engineer",
  "Software Engineer in Test",
  "Test Engineer",
  "SDET",
  "QA Automation Engineer",
  "Quality Engineer",
];
const ROLES_WIDE = ["QA", "Quality", "Test", "SDET"];
const FRESHNESS = 24;
const SEARCH_GAP_MS = 4000;

const SN_ID = "30798d80-7661-4ad4-8c0a-1245b119b317";
const EMBRACE_ID = "720166000044120234";
const EMBRACE_URL = `https://embracesoftwareinc.zohorecruit.com/jobs/careers/${EMBRACE_ID}/Senior-QA-Automation-Engineer`;
const SN_URL = `https://jobs.ashbyhq.com/second-nature/${SN_ID}`;

const STALE_POINTERS = {
  engManager: "https://jobs.ashbyhq.com/second-nature/6ac49e4d-9541-41c0-b523-2eafd8206c92",
  seniorPM: "https://jobs.ashbyhq.com/second-nature/7bcc5b24-5b17-4297-839f-e849b9a90c97",
  directorGTM: "https://jobs.ashbyhq.com/second-nature/e50bf1d6-365f-4d22-aa60-a9d7ae1985dc",
};

const TARGETS = {
  sn: (j) =>
    /second-nature|second nature/i.test(`${j.company} ${j.apply_url}`) &&
    /staff/i.test(j.title) &&
    /quality|qa/i.test(j.title),
  embrace: (j) =>
    /embrace|720166000044120234|embracesoftwareinc\.zohorecruit/i.test(`${j.company} ${j.apply_url}`) &&
    /senior qa automation/i.test(j.title),
};

function score(jobs) {
  const sn = jobs.some(TARGETS.sn);
  const embrace = jobs.some(TARGETS.embrace);
  return {
    sn,
    embrace,
    both: sn && embrace,
    count: jobs.length,
    label: [sn && "SN", embrace && "Em"].filter(Boolean).join("+") || "none",
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function timed(category, name, fn, meta = {}) {
  const t0 = Date.now();
  let result;
  let error;
  try {
    result = await fn();
  } catch (e) {
    error = String(e).split("\n")[0];
  }
  const ms = Date.now() - t0;
  const jobs = result?.jobs ?? result ?? [];
  const s = Array.isArray(jobs) ? score(jobs) : { sn: false, embrace: false, both: false, count: 0, label: "n/a" };
  return {
    category,
    name,
    ms,
    ...s,
    error,
    meta: { ...meta, ...(result?.meta ?? {}), warnings: (result?.warnings ?? []).slice(0, 2) },
  };
}

async function searchQuery(query, source = "web") {
  const provider = await createProviderAsync();
  try {
    const hits = await provider.search({ query, source, role: "QA", freshnessHours: FRESHNESS });
    return hits.filter((h) => /^https?:\/\//.test(h.url));
  } finally {
    await provider.close?.();
  }
}

async function parseZohoPortal(subdomain = "embracesoftwareinc") {
  const url = `https://${subdomain}.zohorecruit.com/jobs/Careers`;
  const res = await httpText(url, { timeoutMs: 30_000 });
  if (!res.ok) return { jobs: [], warnings: [`portal HTTP ${res.status}`] };
  const html = res.text;
  const m = html.match(/value="(\[\{&#34;Client_Name[^"]*)"\s+id="jobs"/);
  if (!m) return { jobs: [], warnings: ["no #jobs blob"] };
  const raw = m[1].replace(/&#34;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'");
  const list = JSON.parse(raw);
  const metaM = html.match(/value="(\{&#34;employee_portal[^"]*)"\s+id="meta"/);
  let company = subdomain;
  if (metaM) {
    const metaRaw = metaM[1].replace(/&#34;/g, '"').replace(/&amp;/g, "&");
    company = JSON.parse(metaRaw)?.org_info?.company_name ?? company;
  }
  const slug = (t) =>
    t.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
  const jobs = list
    .filter((j) => j.Publish !== false)
    .map((j) => ({
      id: j.id,
      title: j.Posting_Title ?? j.Job_Opening_Name,
      company,
      remote: Boolean(j.Remote_Job),
      apply_url: `https://${subdomain}.zohorecruit.com/jobs/careers/${j.id}/${slug(j.Posting_Title ?? j.Job_Opening_Name)}`,
      source: "zoho",
      posted_at: null,
      freshness_confidence: "low",
      location: j.City ?? "",
      snippet: "",
    }));
  return { jobs, warnings: [] };
}

function filterRoles(jobs, roles) {
  const wide = widenRoles(roles);
  const hay = (t) => t.toLowerCase();
  return jobs.filter((j) =>
    wide.some((r) =>
      r
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .every((w) => hay(j.title).includes(w)),
    ),
  );
}

/** All benchmark cases grouped by code path */
function buildCases() {
  const expandBase = { freshness_hours: FRESHNESS, roles: ROLES };
  const cases = [];

  // --- expand_boards: direct board token (no search, no resolve) ---
  cases.push({
    category: "expand.boards",
    name: "boards[{ashby,second-nature}]",
    fn: () => expandBoards({ ...expandBase, boards: [{ source: "ashby", token: "second-nature" }] }),
  });
  cases.push({
    category: "expand.boards",
    name: "boards + include_salary:false",
    fn: () =>
      expandBoards({
        ...expandBase,
        boards: [{ source: "ashby", token: "second-nature" }],
        include_salary: false,
      }),
  });
  cases.push({
    category: "expand.boards",
    name: "boards + widen_roles:false (exact titles only)",
    fn: () =>
      expandBoards({
        ...expandBase,
        boards: [{ source: "ashby", token: "second-nature" }],
        widen_roles: false,
        roles: ["Staff Quality Assurance Engineer"],
      }),
  });
  cases.push({
    category: "expand.boards",
    name: "boards + roles:Staff QA exact",
    fn: () =>
      expandBoards({
        freshness_hours: FRESHNESS,
        boards: [{ source: "ashby", token: "second-nature" }],
        roles: ["Staff Quality Assurance Engineer"],
      }),
  });
  cases.push({
    category: "expand.boards",
    name: "boards + freshness 168h (wider window)",
    fn: () =>
      expandBoards({
        freshness_hours: 168,
        roles: ROLES,
        boards: [{ source: "ashby", token: "second-nature" }],
      }),
  });

  // --- expand_boards: companies → resolveBoards ---
  for (const name of [
    "Second Nature",
    "second nature",
    "SecondNature",
    "Embrace Software Inc",
    "Embrace Software",
    "Embrace",
  ]) {
    cases.push({
      category: "expand.companies",
      name: `companies:["${name}"]`,
      fn: () => expandBoards({ ...expandBase, companies: [name] }),
    });
  }
  cases.push({
    category: "expand.companies",
    name: "companies:[SN, Embrace] (original miss path)",
    fn: () => expandBoards({ ...expandBase, companies: ["Second Nature", "Embrace Software Inc"] }),
  });

  // --- expand_boards: stale URL pointers ---
  for (const [label, url] of Object.entries(STALE_POINTERS)) {
    cases.push({
      category: "expand.urls",
      name: `stale pointer ${label}`,
      fn: () => expandBoards({ freshness_hours: FRESHNESS, roles: ROLES_WIDE, urls: [url] }),
    });
  }
  cases.push({
    category: "expand.urls",
    name: "boardFromUrl parse check",
    fn: async () => {
      const refs = Object.values(STALE_POINTERS).map(boardFromUrl);
      const exp = await expandBoards({
        freshness_hours: FRESHNESS,
        roles: ROLES_WIDE,
        boards: refs.filter(Boolean),
      });
      return exp;
    },
  });
  cases.push({
    category: "expand.urls",
    name: "live SN URL pointer (cheats same-day index)",
    fn: () => expandBoards({ freshness_hours: FRESHNESS, roles: ROLES, urls: [SN_URL] }),
  });

  // --- resolveBoards alone (probe cost, no expand) ---
  cases.push({
    category: "resolveBoards",
    name: "resolve Second Nature",
    fn: async () => {
      const r = await resolveBoards(["Second Nature"]);
      return { jobs: [], meta: r, warnings: r.unresolved };
    },
  });
  cases.push({
    category: "resolveBoards",
    name: "resolve Embrace Software Inc",
    fn: async () => {
      const r = await resolveBoards(["Embrace Software Inc"]);
      return { jobs: [], meta: r, warnings: r.unresolved };
    },
  });

  // --- verify_jobs paths ---
  cases.push({
    category: "verify",
    name: "verify both target URLs",
    fn: () => verifyJobs({ urls: [SN_URL, EMBRACE_URL], freshness_hours: FRESHNESS }),
  });
  cases.push({
    category: "verify",
    name: "verify Embrace only",
    fn: () => verifyJobs({ urls: [EMBRACE_URL], freshness_hours: FRESHNESS }),
  });
  cases.push({
    category: "verify",
    name: "verify Embrace freshness_hours:0 (skip filter)",
    fn: () => verifyJobs({ urls: [EMBRACE_URL], freshness_hours: 0 }),
  });

  // --- zoho portal (proposed expand_zoho) ---
  cases.push({
    category: "zoho.portal",
    name: "portal fetch + role filter",
    fn: async () => {
      const { jobs, warnings } = await parseZohoPortal("embracesoftwareinc");
      return { jobs: filterRoles(jobs, ROLES), warnings };
    },
  });
  cases.push({
    category: "zoho.portal",
    name: "portal fetch all (no role filter)",
    fn: () => parseZohoPortal("embracesoftwareinc"),
  });

  // --- discover_wellfound (control) ---
  cases.push({
    category: "wellfound",
    name: "discover_wellfound QA roles",
    fn: async () => {
      const urls = await discoverWellfound({ roles: ROLES, limit: 30 });
      if (!urls.length) return { jobs: [], warnings: ["0 wellfound URLs"] };
      return verifyJobs({ urls: urls.slice(0, 15), freshness_hours: FRESHNESS });
    },
  });

  // --- find_jobs variants (timeouts) ---
  const findTimeout = (input, ms, label) => ({
    category: "find_jobs",
    name: label,
    fn: () =>
      Promise.race([
        findJobs(input),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms / 1000}s`)), ms)),
      ]),
  });

  cases.push(
    findTimeout(
      { roles: ["QA Engineer"], sources: ["ashby"], freshness_hours: FRESHNESS, limit: 10 },
      90_000,
      "1 role × ashby, expand default, 90s cap",
    ),
  );
  cases.push(
    findTimeout(
      {
        roles: ["QA Engineer"],
        sources: ["ashby"],
        freshness_hours: FRESHNESS,
        limit: 10,
        expand_boards: false,
      },
      90_000,
      "1 role × ashby, expand_boards:false, 90s cap",
    ),
  );
  cases.push(
    findTimeout(
      { roles: ["Senior QA Automation Engineer"], sources: ["zoho"], freshness_hours: FRESHNESS, limit: 10 },
      90_000,
      "1 role × zoho exact title, 90s cap",
    ),
  );
  cases.push(
    findTimeout(
      { roles: ["QA Engineer"], sources: ["ashby", "zoho"], freshness_hours: FRESHNESS, limit: 10 },
      120_000,
      "1 role × ashby+zoho, 120s cap",
    ),
  );
  cases.push(
    findTimeout(
      { roles: ROLES.slice(0, 3), sources: ["ashby", "greenhouse", "lever"], freshness_hours: FRESHNESS, limit: 10 },
      120_000,
      "3 roles × GH+Lever+Ashby (delegated miss sources), 120s cap",
    ),
  );

  return cases;
}

/** Search-driven sequences (rate-limited; run with gaps) */
function buildSearchSequences() {
  const seqs = [];

  const ashbySearches = [
    ["board_discovery qa", "qa remote site:ashbyhq.com"],
    ["board_discovery quality", "quality remote site:ashbyhq.com"],
    ["precise Staff QA title", '"Staff Quality Assurance Engineer" remote site:ashbyhq.com'],
    ["industry Resident Experience", 'site:ashbyhq.com "Resident Experience Platform" remote'],
    ["industry Triple Win", 'site:ashbyhq.com "Triple Win" remote'],
    ["industry proptech", "site:ashbyhq.com proptech remote QA"],
    ["industry RBP", 'site:ashbyhq.com "resident benefits" remote'],
    ["site second-nature board", "site:ashbyhq.com/second-nature"],
  ];

  for (const [label, query] of ashbySearches) {
    seqs.push({
      category: "search→expand",
      name: `ashby: ${label}`,
      async fn() {
        const hits = await searchQuery(query, "ashby");
        const urls = hits.map((h) => h.url).filter((u) => /ashbyhq\.com/.test(u));
        if (!urls.length) return { jobs: [], warnings: [`0 ashby URLs from: ${query}`], meta: { searchHits: 0 } };
        return expandBoards({ urls: urls.slice(0, 20), freshness_hours: FRESHNESS, roles: ROLES });
      },
    });
  }

  const zohoSearches = [
    ["industry banks CU", 'site:zohorecruit.com "450+ banks and credit unions"'],
    ["industry Fortune 500", 'site:zohorecruit.com "16% of the Fortune 500"'],
    ["subdomain site", "site:embracesoftwareinc.zohorecruit.com"],
    ["exact title", '"Senior QA Automation Engineer" site:zohorecruit.com'],
    ["board_discovery qa", "qa remote site:zohorecruit.com"],
    ["QA automation", "QA automation site:zohorecruit.com remote"],
  ];

  for (const [label, query] of zohoSearches) {
    seqs.push({
      category: "search→verify",
      name: `zoho: ${label}`,
      async fn() {
        const hits = await searchQuery(query, "zoho");
        const urls = hits.map((h) => h.url).filter((u) => /zohorecruit\.com/.test(u));
        if (!urls.length) return { jobs: [], warnings: [`0 zoho URLs from: ${query}`], meta: { searchHits: 0 } };
        return verifyJobs({ urls: urls.slice(0, 12), freshness_hours: FRESHNESS });
      },
    });
  }

  // Composite pipelines mirroring delegated agent workflows
  seqs.push({
    category: "pipeline",
    name: "plan_search sources ashby+zoho only → 1 ashby discovery + expand",
    async fn() {
      const plan = buildSearchPlan({
        roles: ROLES,
        freshness_hours: FRESHNESS,
        sources: ["ashby", "zoho"],
      });
      const sweep = plan.board_discovery.find((s) => s.source === "ashby");
      const hits = sweep ? await searchQuery(sweep.site_query, "ashby") : [];
      const urls = hits.map((h) => h.url).filter((u) => /ashbyhq\.com/.test(u));
      const expanded = urls.length
        ? await expandBoards({ urls: urls.slice(0, 15), freshness_hours: FRESHNESS, roles: ROLES })
        : { jobs: [], warnings: ["no ashby discovery hits"] };
      return expanded;
    },
  });

  seqs.push({
    category: "pipeline",
    name: "SN expand + zoho portal (best blind combo)",
    async fn() {
      const [sn, zo] = await Promise.all([
        expandBoards({ companies: ["Second Nature"], freshness_hours: FRESHNESS, roles: ROLES, include_salary: false }),
        parseZohoPortal("embracesoftwareinc").then(({ jobs, warnings }) => ({
          jobs: filterRoles(jobs, ROLES),
          warnings,
        })),
      ]);
      return { jobs: [...sn.jobs, ...zo.jobs], warnings: [...sn.warnings, ...zo.warnings] };
    },
  });

  seqs.push({
    category: "pipeline",
    name: "stale pointer expand + zoho title search verify",
    async fn() {
      const sn = await expandBoards({
        urls: [STALE_POINTERS.engManager],
        freshness_hours: FRESHNESS,
        roles: ROLES_WIDE,
        include_salary: false,
      });
      let emJobs = [];
      const warnings = [...sn.warnings];
      try {
        const hits = await searchQuery('"Senior QA Automation Engineer" site:zohorecruit.com', "zoho");
        const urls = hits.map((h) => h.url).filter((u) => /zohorecruit/.test(u));
        if (urls.length) {
          const v = await verifyJobs({ urls: urls.slice(0, 5), freshness_hours: FRESHNESS });
          emJobs = v.jobs;
          warnings.push(...v.warnings);
        } else {
          warnings.push("zoho title search empty");
        }
      } catch (e) {
        warnings.push(String(e));
      }
      return { jobs: [...sn.jobs, ...emJobs], warnings };
    },
  });

  seqs.push({
    category: "pipeline",
    name: "full delegated (3 GH+L+A sources, 3 roles) — reproduce miss",
    async fn() {
      const roles = ROLES.slice(0, 3);
      const sources = ["ashby", "greenhouse", "lever"];
      const plan = buildSearchPlan({ roles, freshness_hours: FRESHNESS, sources });
      const allUrls = [];
      const warnings = [];
      // Only run first ashby board_discovery + first ashby precise (limit scrape)
      const toRun = [
        ...plan.board_discovery.filter((s) => sources.includes(s.source)).slice(0, 3),
        ...plan.searches.filter((s) => s.source === "ashby").slice(0, 2),
      ];
      for (const s of toRun) {
        try {
          await sleep(SEARCH_GAP_MS);
          const hits = await searchQuery(s.site_query, s.source);
          allUrls.push(...hits.map((h) => h.url));
        } catch (e) {
          warnings.push(`${s.label}: ${String(e).split("\n")[0]}`);
        }
      }
      const ashbyUrls = [...new Set(allUrls)].filter((u) => /ashbyhq\.com/.test(u));
      const exp = ashbyUrls.length
        ? await expandBoards({ urls: ashbyUrls.slice(0, 20), freshness_hours: FRESHNESS, roles })
        : { jobs: [], warnings: ["no ashby URLs collected"] };
      return { jobs: exp.jobs, warnings: [...warnings, ...exp.warnings] };
    },
  });

  return seqs;
}

function printTable(rows) {
  const hdr =
    "Category".padEnd(18) +
    "Found".padEnd(10) +
    "Time".padStart(8) +
    " SN Em  Jobs  Name";
  console.log(hdr);
  console.log("-".repeat(Math.min(120, hdr.length + 40)));
  for (const r of rows) {
    console.log(
      `${r.category.padEnd(18)}${(r.label || "none").padEnd(10)}${String(r.ms).padStart(7)}ms  ${r.sn ? "Y" : "n"}  ${r.embrace ? "Y" : "n"}  ${String(r.count).padStart(3)}  ${r.name}${r.error ? " [ERR]" : ""}`,
    );
  }
}

async function main() {
  process.env.BJS_SEARCH_PROVIDER = process.env.BJS_SEARCH_PROVIDER || "scrape";
  process.env.BJS_LOG_LEVEL = "error";

  const plan = buildSearchPlan({
    roles: ROLES,
    freshness_hours: FRESHNESS,
    sources: ["ashby", "greenhouse", "lever", "zoho"],
  });
  const allQueries = buildQueries({ roles: ROLES, freshness_hours: FRESHNESS, sources: ["ashby", "zoho"] });

  console.log("=== Comprehensive missed-jobs benchmark v2 ===");
  console.log(`Provider: ${process.env.BJS_SEARCH_PROVIDER}`);
  console.log(`Roles: ${ROLES.length} | Freshness: ${FRESHNESS}h`);
  console.log(
    `plan_search query fan-out (7 roles × 4 src): ${buildQueries({ roles: ROLES, sources: ["ashby", "greenhouse", "lever", "zoho"] }).length} precise + ${plan.board_discovery.length} discovery`,
  );
  console.log(`find_jobs default fan-out (50 sources): ${buildQueries({ roles: ROLES }).length} queries`);
  console.log("");

  const results = [];

  // Phase 1: code-path cases (no scrape)
  console.log("--- Phase 1: expand / resolve / verify / portal (no search) ---");
  for (const c of buildCases()) {
    process.stderr.write(`  ${c.category}: ${c.name}\n`);
    results.push(await timed(c.category, c.name, c.fn));
  }

  // Phase 2: search-driven (paced)
  console.log("\n--- Phase 2: search → expand/verify (4s gap) ---");
  for (const s of buildSearchSequences()) {
    process.stderr.write(`  ${s.category}: ${s.name}\n`);
    await sleep(SEARCH_GAP_MS);
    results.push(await timed(s.category, s.name, s.fn));
  }

  // Summary
  console.log("\n=== All results (sorted by score, then time) ===");
  const sorted = [...results].sort((a, b) => {
    const sc = (x) => (x.sn ? 4 : 0) + (x.embrace ? 2 : 0) + (x.both ? 1 : 0);
    return sc(b) - sc(a) || a.ms - b.ms;
  });
  printTable(sorted);

  const both = sorted.filter((r) => r.both && !r.error);
  const snOnly = sorted.filter((r) => r.sn && !r.embrace && !r.error);
  const emOnly = sorted.filter((r) => r.embrace && !r.sn && !r.error);

  console.log("\n=== Finds BOTH (blind) ===");
  for (const r of both.filter((x) => !x.name.includes("verify both") && !x.name.includes("live SN URL"))) {
    console.log(`  ${r.ms}ms  [${r.category}] ${r.name}`);
  }
  if (!both.length) console.log("  (none without direct URLs)");

  console.log("\n=== Fastest SN-only (top 5) ===");
  snOnly.slice(0, 5).forEach((r) => console.log(`  ${r.ms}ms  [${r.category}] ${r.name}`));

  console.log("\n=== Fastest Embrace-only (top 5) ===");
  emOnly.slice(0, 5).forEach((r) => console.log(`  ${r.ms}ms  [${r.category}] ${r.name}`));

  console.log("\n=== Recommended blind pipeline ===");
  const combo = sorted.find((r) => r.name.includes("SN expand + zoho portal"));
  const staleCombo = sorted.find((r) => r.name.includes("stale pointer expand + zoho"));
  if (combo) console.log(`  Known company: ${combo.name} — ${combo.ms}ms, both=${combo.both}`);
  if (staleCombo) console.log(`  Stale pointer: ${staleCombo.name} — ${staleCombo.ms}ms, both=${staleCombo.both}`);

  const outPath = "/tmp/bench-missed-jobs-v2.json";
  writeFileSync(outPath, JSON.stringify(sorted, null, 2));
  console.log(`\nFull JSON: ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
