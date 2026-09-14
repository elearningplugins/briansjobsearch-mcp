#!/usr/bin/env node
/**
 * Experiment: companies.parquet as an MCP catalog, the way it would ship.
 *
 * Proposed runtime shape (mirrors existing expand_boards API):
 *
 *   1. Offline: export parquet → versioned JSON catalog (name, ats, slug, career_url, industry, country)
 *   2. New filter helper (or expand_boards input): catalog_boards({ ats, country, industry, limit })
 *   3. Expandable ATS → expand_boards({ boards: [{source, token}], roles, freshness_hours })
 *   4. Zoho / non-expandable → portal fetch from career_url (proposed expand_zoho)
 *
 * Constraints matching issue #5 recommendations:
 *   - hard cap per call (DEFAULT_BOARD_CAP)
 *   - no job title / description knowledge
 *   - no Google / scrape search
 *   - only generic QA roles + widenRoles (same as expand_boards today)
 *
 * Targets (must NOT be passed as names/titles into the catalog filter):
 *   - Second Nature Staff QA (Ashby second-nature)
 *   - Embrace Senior QA Automation (Zoho embracesoftwareinc)
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { expandBoards } from "../dist/src/core/expandBoards.js";
import { httpText } from "../dist/src/core/http.js";
import { widenRoles } from "../dist/src/core/roleSynonyms.js";

const PARQUET = "/tmp/companies.parquet";
const CATALOG_JSON = "/tmp/bjs-catalog-export.json";
const DEFAULT_BOARD_CAP = 50; // proposed MCP hard cap per expand_boards call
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

const TARGETS = {
  sn: (j) =>
    /second-nature|second nature/i.test(`${j.company} ${j.apply_url}`) &&
    /staff/i.test(j.title) &&
    /quality|qa/i.test(j.title),
  embrace: (j) =>
    /embrace|720166000044120234|embracesoftwareinc/i.test(`${j.company} ${j.apply_url}`) &&
    /senior qa automation/i.test(j.title),
};

/** Offline export step — what `npm run catalog:export` would do. */
function exportCatalog() {
  if (existsSync(CATALOG_JSON)) {
    const rows = JSON.parse(readFileSync(CATALOG_JSON, "utf8"));
    console.log(`catalog cache hit: ${rows.length} rows from ${CATALOG_JSON}`);
    return rows;
  }
  const py = `
import pyarrow.parquet as pq, json
rows = pq.read_table(${JSON.stringify(PARQUET)}, columns=[
  "name","ats","slug","career_url","industry","country"
]).to_pylist()
# Map dataset labels → MCP BoardSource / source slugs
ATS_MAP = {
  "ashbyhq": "ashby",
  "greenhouse": "greenhouse",
  "lever": "lever",
  "bamboohr": "bamboohr",
  "zoho": "zoho",
  "workable": "workable",
  "recruitee": "recruitee",
  "teamtailor": "teamtailor",
  "smartrecruiters": "smartrecruiters",
  "breezy": "breezy",
  "jobdiva": "jobdiva",
  "pinpoint": "pinpoint",
  "applicantpro": "applicantpro",
  "trakstar": "trakstar",
  "jazzhr": "jazzhr",
  "isolved": "isolved",
  "gohire": "gohire",
  "jobscore": "jobscore",
  "join": "join",
  "ultipro": "ultipro",
  "personio": "personio",
  "rippling": "rippling",
  "paylocity": "paylocity",
  "adp": "adp",
  "oracle": "oracle",
  "workday": "workday",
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
  console.log(`exported catalog: ${rows.length} rows → ${CATALOG_JSON}`);
  return rows;
}

/**
 * Proposed MCP helper: catalog_boards(filter).
 * Does NOT accept company names or job titles — only ATS / geography / industry.
 */
function catalogBoards(catalog, { sources, country, industry, limit = DEFAULT_BOARD_CAP }) {
  let rows = catalog;
  if (sources?.length) {
    const set = new Set(sources);
    rows = rows.filter((r) => set.has(r.source));
  }
  if (country) rows = rows.filter((r) => r.country === country.toLowerCase());
  if (industry) rows = rows.filter((r) => r.industry === industry.toLowerCase());
  const total = rows.length;
  const capped = rows.slice(0, limit);
  return { total, boards: capped, rows: capped };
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

async function parseZohoPortal(careerUrl) {
  // career_url from parquet is already the Careers list page
  const url = careerUrl.includes("/jobs/") ? careerUrl : careerUrl.replace(/\/$/, "") + "/jobs/Careers";
  const host = new URL(url).hostname;
  const sub = host.replace(/\.zohorecruit\.com$/, "");
  const res = await httpText(url, { timeoutMs: 20_000 });
  if (!res.ok) return { jobs: [], warning: `HTTP ${res.status}` };
  const m = res.text.match(/value="(\[\{&#34;Client_Name[^"]*)"\s+id="jobs"/);
  if (!m) return { jobs: [], warning: "no #jobs blob" };
  const list = JSON.parse(m[1].replace(/&#34;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'"));
  const slug = (t) =>
    t
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-");
  return {
    jobs: list
      .filter((j) => j.Publish !== false)
      .map((j) => ({
        title: j.Posting_Title ?? j.Job_Opening_Name,
        company: sub,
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

async function expandZohoCatalog(rows, roles, { concurrency = 4 } = {}) {
  const wide = widenRoles(roles);
  const jobs = [];
  const warnings = [];
  let i = 0;
  async function worker() {
    while (i < rows.length) {
      const idx = i++;
      const row = rows[idx];
      try {
        const { jobs: portalJobs, warning } = await parseZohoPortal(row.career_url);
        if (warning) warnings.push(`${row.token}: ${warning}`);
        for (const j of portalJobs) {
          if (titleMatch(j.title, wide)) {
            jobs.push({ ...j, company: row.name || j.company });
          }
        }
      } catch (e) {
        warnings.push(`${row.token}: ${String(e).split("\n")[0]}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { jobs, warnings };
}

function score(jobs) {
  return {
    sn: jobs.some(TARGETS.sn),
    embrace: jobs.some(TARGETS.embrace),
    count: jobs.length,
  };
}

async function timed(name, fn) {
  const t0 = Date.now();
  let result;
  let error;
  try {
    result = await fn();
  } catch (e) {
    error = String(e).split("\n")[0];
  }
  const ms = Date.now() - t0;
  const jobs = result?.jobs ?? [];
  const s = score(jobs);
  return { name, ms, ...s, jobCount: jobs.length, error, meta: result?.meta, warnings: result?.warnings?.slice(0, 3) };
}

async function main() {
  process.env.BJS_LOG_LEVEL = "error";
  console.log("=== Parquet catalog → MCP expand experiment ===\n");
  console.log("Rules: no company names in filters, no job titles/descriptions.");
  console.log(`Roles only (widened by expand_boards): ${ROLES.join(", ")}`);
  console.log(`Hard cap per call: ${DEFAULT_BOARD_CAP} boards\n`);

  const catalog = exportCatalog();
  const snIn = catalog.find((r) => r.source === "ashby" && r.token === "second-nature");
  const emIn = catalog.find((r) => r.source === "zoho" && r.token === "embracesoftwareinc");
  console.log("Catalog contains targets (lookup for proof only — not used as filter input):");
  console.log("  SN:", snIn ? `${snIn.name} / ${snIn.source}:${snIn.token} / ${snIn.industry}` : "MISSING");
  console.log("  Em:", emIn ? `${emIn.name} / ${emIn.source}:${emIn.token} / ${emIn.industry}` : "MISSING");
  console.log("");

  const results = [];

  // --- A. MCP path: industry slice → boards:[] → expand_boards (Ashby) ---
  // Filter mirrors what plan_search / expand would take: ATS + country + industry.
  // Second Nature is in ashby / US / computer software (608 boards).
  {
    const { total, boards } = catalogBoards(catalog, {
      sources: ["ashby"],
      country: "united states",
      industry: "computer software",
      limit: 10_000, // full slice; MCP would page with hard cap
    });
    console.log(
      `Ashby US computer-software slice: ${total} boards (SN present: ${boards.some((b) => b.token === "second-nature")})`,
    );

    // A1: single expand_boards call with hard cap 50 — may miss if SN not in first 50
    results.push(
      await timed(
        `A1 expand_boards boards[0..${DEFAULT_BOARD_CAP}) ashby US software (cap ${DEFAULT_BOARD_CAP})`,
        async () => {
          const page = boards.slice(0, DEFAULT_BOARD_CAP).map((r) => ({ source: r.source, token: r.token }));
          return expandBoards({
            boards: page,
            roles: ROLES,
            freshness_hours: FRESHNESS,
            defer_salary: true,
            limit: 100,
          });
        },
      ),
    );

    // A2: page through full industry slice with cap=50 until SN found or exhausted
    // This is how MCP would actually sweep a catalog filter.
    results.push(
      await timed(
        `A2 paged expand_boards full ashby US software (${total} boards, pages of ${DEFAULT_BOARD_CAP})`,
        async () => {
          const allJobs = [];
          const warnings = [];
          let pages = 0;
          let foundSn = false;
          for (let offset = 0; offset < boards.length; offset += DEFAULT_BOARD_CAP) {
            pages++;
            const page = boards.slice(offset, offset + DEFAULT_BOARD_CAP).map((r) => ({
              source: r.source,
              token: r.token,
            }));
            const exp = await expandBoards({
              boards: page,
              roles: ROLES,
              freshness_hours: FRESHNESS,
              defer_salary: true,
              limit: 200,
            });
            allJobs.push(...exp.jobs);
            warnings.push(...exp.warnings);
            if (allJobs.some(TARGETS.sn)) {
              foundSn = true;
              // Early stop once target found — realistic agent behavior
              return {
                jobs: allJobs,
                warnings,
                meta: {
                  pages,
                  boards_touched: Math.min(offset + DEFAULT_BOARD_CAP, boards.length),
                  early_stop: true,
                  sn_page: pages,
                },
              };
            }
          }
          return {
            jobs: allJobs,
            warnings,
            meta: { pages, boards_touched: boards.length, early_stop: foundSn },
          };
        },
      ),
    );

    // A3: cheat-upper-bound — parquet gives slug, one board expand (no resolveBoards probes)
    // Still no job title knowledge.
    results.push(
      await timed("A3 expand_boards boards:[{ashby,second-nature}] slug from catalog (upper bound)", async () =>
        expandBoards({
          boards: [{ source: "ashby", token: "second-nature" }],
          roles: ROLES,
          freshness_hours: FRESHNESS,
          defer_salary: true,
        }),
      ),
    );
  }

  // --- B. Zoho catalog → portal expand (proposed expand_zoho) ---
  {
    const { total, rows } = catalogBoards(catalog, {
      sources: ["zoho"],
      country: "united states",
      industry: "computer software",
      limit: 10_000,
    });
    console.log(
      `Zoho US computer-software slice: ${total} portals (Em present: ${rows.some((r) => r.token === "embracesoftwareinc")})`,
    );

    results.push(
      await timed(
        `B1 expand_zoho portals[0..${DEFAULT_BOARD_CAP}) zoho US software (cap ${DEFAULT_BOARD_CAP})`,
        async () => {
          const page = rows.slice(0, DEFAULT_BOARD_CAP);
          return expandZohoCatalog(page, ROLES);
        },
      ),
    );

    results.push(
      await timed(
        `B2 paged expand_zoho full zoho US software (${total} portals, pages of ${DEFAULT_BOARD_CAP})`,
        async () => {
          const allJobs = [];
          const warnings = [];
          let pages = 0;
          for (let offset = 0; offset < rows.length; offset += DEFAULT_BOARD_CAP) {
            pages++;
            const page = rows.slice(offset, offset + DEFAULT_BOARD_CAP);
            const exp = await expandZohoCatalog(page, ROLES);
            allJobs.push(...exp.jobs);
            warnings.push(...exp.warnings);
            if (allJobs.some(TARGETS.embrace)) {
              return {
                jobs: allJobs,
                warnings,
                meta: {
                  pages,
                  portals_touched: Math.min(offset + DEFAULT_BOARD_CAP, rows.length),
                  early_stop: true,
                },
              };
            }
          }
          return { jobs: allJobs, warnings, meta: { pages, portals_touched: rows.length } };
        },
      ),
    );

    results.push(
      await timed("B3 expand_zoho single portal from catalog career_url (upper bound)", async () => {
        const row = rows.find((r) => r.token === "embracesoftwareinc");
        return expandZohoCatalog([row], ROLES);
      }),
    );
  }

  // --- C. Combined MCP pipeline: industry catalog → both ATS classes ---
  results.push(
    await timed("C catalog pipeline: ashby page-until-SN + zoho page-until-Em (early stop)", async () => {
      const ashby = catalogBoards(catalog, {
        sources: ["ashby"],
        country: "united states",
        industry: "computer software",
        limit: 10_000,
      });
      const zoho = catalogBoards(catalog, {
        sources: ["zoho"],
        country: "united states",
        industry: "computer software",
        limit: 10_000,
      });

      const allJobs = [];
      const meta = { ashby_pages: 0, zoho_pages: 0 };

      // Parallel ATS classes — how find_jobs / expand would fan out
      await Promise.all([
        (async () => {
          for (let offset = 0; offset < ashby.boards.length; offset += DEFAULT_BOARD_CAP) {
            meta.ashby_pages++;
            const page = ashby.boards.slice(offset, offset + DEFAULT_BOARD_CAP).map((r) => ({
              source: r.source,
              token: r.token,
            }));
            const exp = await expandBoards({
              boards: page,
              roles: ROLES,
              freshness_hours: FRESHNESS,
              defer_salary: true,
              limit: 200,
            });
            allJobs.push(...exp.jobs);
            if (allJobs.some(TARGETS.sn)) break;
          }
        })(),
        (async () => {
          for (let offset = 0; offset < zoho.rows.length; offset += DEFAULT_BOARD_CAP) {
            meta.zoho_pages++;
            const page = zoho.rows.slice(offset, offset + DEFAULT_BOARD_CAP);
            const exp = await expandZohoCatalog(page, ROLES);
            allJobs.push(...exp.jobs);
            if (allJobs.some(TARGETS.embrace)) break;
          }
        })(),
      ]);

      return { jobs: allJobs, meta };
    }),
  );

  // --- D. Baseline without catalog: companies resolve (needs names) vs boards from catalog ---
  results.push(
    await timed("D1 baseline: expand_boards companies:['Second Nature'] (name known, no parquet)", async () =>
      expandBoards({
        companies: ["Second Nature"],
        roles: ROLES,
        freshness_hours: FRESHNESS,
        defer_salary: true,
      }),
    ),
  );

  // Print
  console.log("\n=== Results ===");
  console.log("Found".padEnd(10) + "Time".padStart(8) + "  SN Em  Jobs  Sequence");
  console.log("-".repeat(90));
  for (const r of results) {
    const label = [r.sn && "SN", r.embrace && "Em"].filter(Boolean).join("+") || "none";
    console.log(
      `${label.padEnd(10)}${String(r.ms).padStart(7)}ms  ${r.sn ? "Y" : "n"}  ${r.embrace ? "Y" : "n"}  ${String(r.jobCount).padStart(3)}  ${r.name}${r.error ? " [ERR]" : ""}`,
    );
    if (r.meta && (r.meta.pages || r.meta.ashby_pages || r.meta.early_stop)) {
      console.log(`           meta: ${JSON.stringify(r.meta)}`);
    }
  }

  writeFileSync("/tmp/bench-parquet-catalog.json", JSON.stringify(results, null, 2));
  console.log("\nJSON: /tmp/bench-parquet-catalog.json");

  // Verdict
  const a2 = results.find((r) => r.name.startsWith("A2"));
  const b2 = results.find((r) => r.name.startsWith("B2"));
  const c = results.find((r) => r.name.startsWith("C "));
  const a3 = results.find((r) => r.name.startsWith("A3"));
  const b3 = results.find((r) => r.name.startsWith("B3"));
  const d1 = results.find((r) => r.name.startsWith("D1"));

  console.log("\n=== Proof summary ===");
  console.log(`Catalog filter (industry+ATS+country) alone — no titles, no company names in the filter:`);
  console.log(
    `  Ashby paged slice found SN: ${a2?.sn} in ${a2?.ms}ms (pages=${a2?.meta?.pages}, boards_touched=${a2?.meta?.boards_touched})`,
  );
  console.log(
    `  Zoho paged slice found Em: ${b2?.embrace} in ${b2?.ms}ms (pages=${b2?.meta?.pages}, portals_touched=${b2?.meta?.portals_touched})`,
  );
  console.log(`  Combined parallel pipeline both: sn=${c?.sn} em=${c?.embrace} in ${c?.ms}ms`);
  console.log(`Upper bound if catalog lookup returned the exact board (still no title knowledge):`);
  console.log(`  Ashby one-board expand: ${a3?.ms}ms sn=${a3?.sn}`);
  console.log(`  Zoho one-portal fetch:  ${b3?.ms}ms em=${b3?.embrace}`);
  console.log(`Baseline name-resolve without parquet slug (probes GH/Lever/Ashby/Bamboo):`);
  console.log(`  companies:['Second Nature']: ${d1?.ms}ms sn=${d1?.sn}`);
  console.log(
    `\nVs search under scrape (bench #7): board_discovery / industry sweeps → RateLimitedError or 0 targets; find_jobs → 120s timeout.`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
