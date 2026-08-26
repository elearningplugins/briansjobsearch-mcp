#!/usr/bin/env node
/**
 * Efficiency & effectiveness bench suite (top-3 from brainstorm).
 *
 *   1. budget   — TTFH, wall budgets, page-order strategies
 *   2. gold     — blind gold-set recall under catalog-only path
 *   3. deadline — Cursor-like kill at 25s / 60s (partial results vs empty)
 *
 * Usage:
 *   node scripts/bench-efficiency-suite.mjs --test all
 *   node scripts/bench-efficiency-suite.mjs --test budget
 *   node scripts/bench-efficiency-suite.mjs --test gold
 *   node scripts/bench-efficiency-suite.mjs --test deadline
 *   node scripts/bench-efficiency-suite.mjs --test budget --budgets 15,30,60
 *
 * Requires: dist/ built, /tmp/companies.parquet (or cached /tmp/bjs-catalog-export.json)
 * Related: issues #5 #6 #7 #8
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expandBoards } from "../dist/src/core/expandBoards.js";
import { httpText } from "../dist/src/core/http.js";
import { widenRoles } from "../dist/src/core/roleSynonyms.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PARQUET = "/tmp/companies.parquet";
const CATALOG_JSON = "/tmp/bjs-catalog-export.json";
const GOLD_PATH = join(__dirname, "fixtures/efficiency-gold-set.json");
const OUT_JSON = "/tmp/bench-efficiency-suite.json";
const PAGE = 50;
const FRESHNESS = 24;
const ROLES = [
  "QA Engineer",
  "Quality Assurance Engineer",
  "Software Engineer in Test",
  "Test Engineer",
  "SDET",
  "QA Automation Engineer",
  "Quality Engineer",
];

function parseArgs(argv) {
  const flags = { test: "all", budgets: "15,30,60,120", deadlines: "25,60", quick: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--test") flags.test = argv[++i];
    else if (argv[i] === "--budgets") flags.budgets = argv[++i];
    else if (argv[i] === "--deadlines") flags.deadlines = argv[++i];
    else if (argv[i] === "--quick") flags.quick = true;
    else if (argv[i] === "--help") flags.help = true;
  }
  if (flags.quick) {
    flags.budgets = flags.budgets === "15,30,60,120" ? "15,30,60" : flags.budgets;
  }
  return flags;
}

function exportCatalog() {
  if (existsSync(CATALOG_JSON)) {
    return JSON.parse(readFileSync(CATALOG_JSON, "utf8"));
  }
  const py = `
import pyarrow.parquet as pq, json
rows = pq.read_table(${JSON.stringify(PARQUET)}, columns=[
  "name","ats","slug","career_url","industry","country"
]).to_pylist()
ATS_MAP = {
  "ashbyhq": "ashby", "greenhouse": "greenhouse", "lever": "lever",
  "bamboohr": "bamboohr", "zoho": "zoho", "workable": "workable",
  "recruitee": "recruitee", "teamtailor": "teamtailor",
  "smartrecruiters": "smartrecruiters", "breezy": "breezy",
  "jobdiva": "jobdiva", "pinpoint": "pinpoint",
  "applicantpro": "applicantpro", "trakstar": "trakstar",
  "jazzhr": "jazzhr", "isolved": "isolved", "gohire": "gohire",
  "jobscore": "jobscore", "join": "join", "ultipro": "ultipro",
  "personio": "personio", "rippling": "rippling",
  "paylocity": "paylocity", "adp": "adp", "oracle_hcm": "oracle",
  "workday": "workday", "trakstar_hire": "trakstar",
}
out = []
for r in rows:
    src = ATS_MAP.get((r.get("ats") or "").lower())
    if not src or not r.get("slug"):
        continue
    out.append({
        "name": r.get("name") or "",
        "source": src,
        "token": r["slug"],
        "career_url": r.get("career_url") or "",
        "industry": (r.get("industry") or "").lower(),
        "country": (r.get("country") or "").lower(),
    })
print(json.dumps(out))
`;
  const res = spawnSync("/tmp/pqenv/bin/python", ["-c", py], {
    encoding: "utf8",
    maxBuffer: 80 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(res.stderr || "catalog export failed");
  const rows = JSON.parse(res.stdout);
  writeFileSync(CATALOG_JSON, JSON.stringify(rows));
  return rows;
}

function catalogBoards(catalog, { sources, country, industry }) {
  let rows = catalog;
  if (sources?.length) {
    const set = new Set(sources);
    rows = rows.filter((r) => set.has(r.source));
  }
  if (country) rows = rows.filter((r) => r.country === country.toLowerCase());
  if (industry) rows = rows.filter((r) => r.industry === industry.toLowerCase());
  return rows;
}

function shuffle(arr, seed = 1) {
  const a = [...arr];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function orderBoards(rows, strategy) {
  if (strategy === "parquet") return [...rows];
  if (strategy === "name") return [...rows].sort((a, b) => a.name.localeCompare(b.name));
  if (strategy === "token") return [...rows].sort((a, b) => a.token.localeCompare(b.token));
  if (strategy === "shuffle") return shuffle(rows, 42);
  // Prefer tokens that look "product-ish" mid-alphabet — weak heuristic demo
  if (strategy === "token-mid") {
    return [...rows].sort((a, b) => {
      const score = (t) => Math.abs(t.charCodeAt(0) - 109); // distance from 'm'
      return score(a.token) - score(b.token) || a.token.localeCompare(b.token);
    });
  }
  throw new Error(`unknown order ${strategy}`);
}

function compileMatcher(gold) {
  const urlRe = new RegExp(gold.match.url_or_company, "i");
  const titleRe = new RegExp(gold.match.title, "i");
  return (j) => urlRe.test(`${j.company} ${j.apply_url}`) && titleRe.test(j.title);
}

function titleMatch(title, roles) {
  const hay = title.toLowerCase();
  return roles.some((role) =>
    role
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((w) => hay.includes(w)),
  );
}

async function parseZohoPortal(careerUrl, companyName) {
  const url = careerUrl.includes("/jobs/")
    ? careerUrl
    : careerUrl.replace(/\/$/, "") + "/jobs/Careers";
  const host = new URL(url).hostname;
  const sub = host.replace(/\.zohorecruit\.com$/, "");
  const res = await httpText(url, { timeoutMs: 20_000 });
  if (!res.ok) return { jobs: [], warning: `HTTP ${res.status}` };
  const m = res.text.match(/value="(\[\{&#34;Client_Name[^"]*)"\s+id="jobs"/);
  if (!m) return { jobs: [], warning: "no #jobs blob" };
  const list = JSON.parse(m[1].replace(/&#34;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'"));
  const slug = (t) => t.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
  return {
    jobs: list
      .filter((j) => j.Publish !== false)
      .map((j) => ({
        title: j.Posting_Title ?? j.Job_Opening_Name,
        company: companyName || sub,
        apply_url: `https://${sub}.zohorecruit.com/jobs/careers/${j.id}/${slug(j.Posting_Title ?? "")}`,
        source: "zoho",
        posted_at: null,
        freshness_confidence: "low",
        remote: Boolean(j.Remote_Job),
        location: j.City ?? "",
        snippet: "",
        id: String(j.id),
      })),
  };
}

async function expandPage(pageRows, roles) {
  const ashbyLike = pageRows.filter((r) => r.source !== "zoho");
  const zoho = pageRows.filter((r) => r.source === "zoho");
  const jobs = [];
  const warnings = [];
  let httpish = 0;

  if (ashbyLike.length) {
    const exp = await expandBoards({
      boards: ashbyLike.map((r) => ({ source: r.source, token: r.token })),
      roles,
      freshness_hours: FRESHNESS,
      include_salary: false,
      limit: 200,
    });
    jobs.push(...exp.jobs);
    warnings.push(...exp.warnings);
    httpish += ashbyLike.length;
  }

  if (zoho.length) {
    const wide = widenRoles(roles);
    for (const row of zoho) {
      httpish += 1;
      try {
        const { jobs: portalJobs, warning } = await parseZohoPortal(row.career_url, row.name);
        if (warning) warnings.push(`${row.token}: ${warning}`);
        for (const j of portalJobs) {
          if (titleMatch(j.title, wide)) jobs.push(j);
        }
      } catch (e) {
        warnings.push(`${row.token}: ${String(e).split("\n")[0]}`);
      }
    }
  }

  return { jobs, warnings, httpish };
}

/**
 * Page through an ordered board list until matcher hits, budget, or deadline.
 * Returns TTFH (ms to first match) and final stats.
 */
async function pageUntil({
  boards,
  roles,
  match,
  pageSize = PAGE,
  budgetMs = Infinity,
  deadlineMs = Infinity,
  label = "",
}) {
  const t0 = Date.now();
  const allJobs = [];
  let pages = 0;
  let boardsTouched = 0;
  let httpish = 0;
  let ttfh = null;
  let hit = null;
  let stopReason = "exhausted";

  if (deadlineMs <= 0) {
    return {
      label,
      ms: 0,
      ttfh: null,
      found: false,
      hit: null,
      pages: 0,
      boardsTouched: 0,
      boardsTotal: boards.length,
      httpish: 0,
      jobCount: 0,
      stopReason: "deadline",
    };
  }

  for (let offset = 0; offset < boards.length; offset += pageSize) {
    if (Date.now() - t0 >= deadlineMs) {
      stopReason = "deadline";
      break;
    }
    if (Date.now() - t0 >= budgetMs) {
      stopReason = "budget";
      break;
    }

    pages++;
    const page = boards.slice(offset, offset + pageSize);
    boardsTouched += page.length;
    const { jobs, httpish: h } = await expandPage(page, roles);
    httpish += h;
    allJobs.push(...jobs);

    const found = jobs.find(match);
    if (found && ttfh == null) {
      ttfh = Date.now() - t0;
      hit = { title: found.title, company: found.company, url: found.apply_url };
      stopReason = "found";
      break; // early stop on first gold hit
    }
  }

  return {
    label,
    ms: Date.now() - t0,
    ttfh,
    found: Boolean(hit),
    hit,
    pages,
    boardsTouched,
    boardsTotal: boards.length,
    httpish,
    jobCount: allJobs.length,
    stopReason,
  };
}

function loadGold() {
  return JSON.parse(readFileSync(GOLD_PATH, "utf8"));
}

// --- Test 1: budget + TTFH + page order ---
async function testBudget(catalog, flags) {
  console.log("\n=== 1. BUDGET / TTFH / PAGE ORDER ===\n");
  const gold = loadGold().filter((g) => !g.trap);
  const budgetSecs = flags.budgets.split(",").map(Number);
  const orders = flags.quick ? ["parquet", "shuffle"] : ["parquet", "token", "name", "shuffle"];
  const results = [];

  for (const g of gold) {
    const slice = catalogBoards(catalog, g.catalog_slice);
    const match = compileMatcher(g);
    const idx = slice.findIndex((r) => r.token === g.token);
    console.log(`${g.label}: slice=${slice.length} tokenIndex=${idx} (page ${Math.floor(idx / PAGE) + 1})`);

    // Upper bound: direct board/portal
    const direct = await pageUntil({
      boards: slice.filter((r) => r.token === g.token),
      roles: ROLES,
      match,
      label: `${g.id}/direct`,
    });
    results.push({ test: "budget", gold: g.id, order: "direct", budgetMs: null, ...direct });
    console.log(`  direct: found=${direct.found} ttfh=${direct.ttfh}ms total=${direct.ms}ms`);

    for (const order of orders) {
      const ordered = orderBoards(slice, order);
      const orderedIdx = ordered.findIndex((r) => r.token === g.token);

      // Single walk: record milestone snapshots without re-fetching
      const t0 = Date.now();
      const milestones = Object.fromEntries(budgetSecs.map((s) => [s, { found: false, ms: null }]));
      let ttfh = null;
      let hit = null;
      let pages = 0;
      let boardsTouched = 0;
      let jobCount = 0;
      let stopReason = "exhausted";

      for (let offset = 0; offset < ordered.length; offset += PAGE) {
        pages++;
        const page = ordered.slice(offset, offset + PAGE);
        boardsTouched += page.length;
        const { jobs } = await expandPage(page, ROLES);
        jobCount += jobs.length;
        const elapsed = Date.now() - t0;

        for (const s of budgetSecs) {
          if (!milestones[s].found && elapsed <= s * 1000 && jobs.some(match)) {
            milestones[s] = { found: true, ms: elapsed };
          }
          // If we already passed the budget window without finding, leave found=false
        }

        if (jobs.some(match) && ttfh == null) {
          ttfh = elapsed;
          hit = jobs.find(match);
          stopReason = "found";
          // Mark any budget >= ttfh as found at ttfh
          for (const s of budgetSecs) {
            if (ttfh <= s * 1000) milestones[s] = { found: true, ms: ttfh };
          }
          break;
        }
      }

      const totalMs = Date.now() - t0;
      for (const s of budgetSecs) {
        // If still searching past budget with no hit, milestone stays not found
        if (ttfh == null && totalMs > s * 1000 && milestones[s].ms == null) {
          milestones[s] = { found: false, ms: s * 1000 };
        }
        results.push({
          test: "budget",
          gold: g.id,
          order,
          budgetMs: s * 1000,
          tokenIndexInOrder: orderedIdx,
          found: milestones[s].found,
          ttfh: milestones[s].found ? milestones[s].ms : null,
          ms: milestones[s].ms ?? Math.min(totalMs, s * 1000),
          pages,
          boardsTouched,
          stopReason: milestones[s].found ? "found" : ttfh ? "found-after-budget" : stopReason,
        });
      }

      results.push({
        test: "budget",
        gold: g.id,
        order,
        budgetMs: null,
        tokenIndexInOrder: orderedIdx,
        found: Boolean(ttfh),
        ttfh,
        ms: totalMs,
        pages,
        boardsTouched,
        boardsTotal: ordered.length,
        jobCount,
        stopReason,
        hit: hit
          ? { title: hit.title, company: hit.company, url: hit.apply_url }
          : null,
      });

      console.log(
        `  order=${order.padEnd(8)} idx=${String(orderedIdx).padStart(4)} ttfh=${String(ttfh).padStart(6)}ms pages=${pages} stop=${stopReason}`,
      );
      console.log(
        `    budgets: ${budgetSecs.map((s) => `${s}s=${milestones[s].found ? "HIT" : "miss"}`).join(" ")}`,
      );
    }
  }

  return results;
}

// --- Test 2: gold-set recall (blind catalog) ---
async function testGold(catalog) {
  console.log("\n=== 2. GOLD SET RECALL (catalog-blind) ===\n");
  const gold = loadGold();
  const results = [];

  for (const g of gold) {
    const match = compileMatcher(g);

    if (g.trap) {
      // Expanding the trap board should NOT count as Embrace Software success
      const embraceMatcher = compileMatcher(
        gold.find((x) => x.id === "embrace-senior-qa-automation"),
      );
      const t0 = Date.now();
      const exp = await expandBoards({
        boards: [{ source: "greenhouse", token: "embrace" }],
        roles: ROLES,
        freshness_hours: FRESHNESS,
        include_salary: false,
        limit: 50,
      });
      const falseWin = exp.jobs.some(embraceMatcher);
      const row = {
        test: "gold",
        gold: g.id,
        trap: true,
        ms: Date.now() - t0,
        found: false,
        falsePositiveAsEmbraceQA: falseWin,
        jobCount: exp.jobs.length,
        pass: !falseWin,
      };
      results.push(row);
      console.log(
        `TRAP ${g.label}: greenhouse/embrace jobs=${exp.jobs.length} falsePositiveAsEmbraceQA=${falseWin} pass=${row.pass}`,
      );
      continue;
    }

    const slice = catalogBoards(catalog, g.catalog_slice);
    const run = await pageUntil({
      boards: orderBoards(slice, "parquet"),
      roles: ROLES,
      match,
      label: g.id,
    });

    // Also: does direct catalog token work?
    const direct = await pageUntil({
      boards: [{ ...slice.find((r) => r.token === g.token) }].filter(Boolean),
      roles: ROLES,
      match,
      label: `${g.id}/token`,
    });

    const row = {
      test: "gold",
      gold: g.id,
      label: g.label,
      ats: g.ats,
      sliceSize: slice.length,
      blind: run,
      direct,
      pass: run.found && direct.found,
    };
    results.push(row);
    console.log(
      `${g.id}: blind_found=${run.found} ttfh=${run.ttfh}ms direct_found=${direct.found} pass=${row.pass}`,
    );
  }

  const positives = results.filter((r) => !r.trap);
  const traps = results.filter((r) => r.trap);
  console.log(
    `\nGold recall: ${positives.filter((r) => r.pass).length}/${positives.length}  traps_pass: ${traps.filter((r) => r.pass).length}/${traps.length}`,
  );
  return results;
}

// --- Test 3: MCP deadline kill-switch ---
async function testDeadline(catalog, flags) {
  console.log("\n=== 3. MCP DEADLINE KILL-SWITCH ===\n");
  const deadlines = flags.deadlines.split(",").map(Number);
  const gold = loadGold().filter((g) => !g.trap);
  const results = [];

  // Pipeline: parallel Ashby software + Zoho software pages (same as catalog experiment C)
  // but abort when deadline fires — return whatever was found.
  for (const sec of deadlines) {
    const deadlineMs = sec * 1000;
    const t0 = Date.now();
    const found = {};
    const partial = [];

    await Promise.all(
      gold.map(async (g) => {
        const slice = orderBoards(catalogBoards(catalog, g.catalog_slice), "parquet");
        const match = compileMatcher(g);
        const run = await pageUntil({
          boards: slice,
          roles: ROLES,
          match,
          deadlineMs: deadlineMs - (Date.now() - t0),
          label: `${g.id}@${sec}s`,
        });
        found[g.id] = run.found;
        partial.push(run);
      }),
    );

    const ms = Date.now() - t0;
    const both = gold.every((g) => found[g.id]);
    const any = gold.some((g) => found[g.id]);
    const row = {
      test: "deadline",
      deadlineSec: sec,
      ms,
      found,
      both,
      any,
      empty: !any,
      partial,
    };
    results.push(row);
    console.log(
      `deadline ${sec}s: ms=${ms} found=${JSON.stringify(found)} both=${both} empty=${!any}`,
    );
  }

  // Contrast: find_jobs-style timeout with no partial (simulated) — we only report the catalog path
  console.log(
    "\nNote: under scrape, find_jobs often returns empty after timeout (#7).",
  );
  console.log(
    "Catalog path should return partial hits when deadline fires mid-page.",
  );
  return results;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(`Usage: node scripts/bench-efficiency-suite.mjs --test all|budget|gold|deadline [--quick]`);
    process.exit(0);
  }

  process.env.BJS_LOG_LEVEL = "error";
  console.log("=== Efficiency & effectiveness suite ===");
  console.log(
    `test=${flags.test} budgets=${flags.budgets} deadlines=${flags.deadlines} quick=${flags.quick}`,
  );
  console.log(`gold=${GOLD_PATH}`);

  const catalog = exportCatalog();
  console.log(`catalog rows: ${catalog.length}`);

  const all = [];
  const which = flags.test;

  if (which === "all" || which === "budget") {
    all.push(...(await testBudget(catalog, flags)));
  }
  if (which === "all" || which === "gold") {
    all.push(...(await testGold(catalog)));
  }
  if (which === "all" || which === "deadline") {
    all.push(...(await testDeadline(catalog, flags)));
  }

  writeFileSync(OUT_JSON, JSON.stringify({ when: new Date().toISOString(), results: all }, null, 2));
  console.log(`\nWrote ${OUT_JSON} (${all.length} result rows)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
