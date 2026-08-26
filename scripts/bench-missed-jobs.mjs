#!/usr/bin/env node
/**
 * Benchmark tool sequences for finding the two jobs missed in the Aug 25 QA run:
 *  - Second Nature Staff QA (Ashby)
 *  - Embrace Senior QA Automation Engineer (Zoho)
 */
import { expandBoards } from "../dist/src/core/expandBoards.js";
import { verifyJobs } from "../dist/src/core/verifyJobs.js";
import { findJobs } from "../dist/src/core/findJobs.js";
import { buildSearchPlan } from "../dist/src/core/searchPlan.js";
import { createProviderAsync } from "../dist/src/providers/index.js";
import { discoverWellfound } from "../dist/src/core/wellfound.js";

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

const TARGETS = {
  secondNature: {
    label: "Second Nature Staff QA",
    test: (j) =>
      /second nature/i.test(`${j.company} ${j.apply_url}`) &&
      /staff/i.test(j.title) &&
      /quality|qa/i.test(j.title),
    id: "30798d80-7661-4ad4-8c0a-1245b119b317",
  },
  embrace: {
    label: "Embrace Senior QA",
    test: (j) =>
      /embrace|720166000044120234/i.test(`${j.company} ${j.apply_url}`) &&
      /senior qa automation/i.test(j.title),
    id: "720166000044120234",
  },
};

const STALE_SN_URL =
  "https://jobs.ashbyhq.com/second-nature/6ac49e4d-9541-41c0-b523-2eafd8206c92";
const EMBRACE_URL =
  "https://embracesoftwareinc.zohorecruit.com/jobs/careers/720166000044120234/Senior-QA-Automation-Engineer";

function hits(jobs) {
  return {
    sn: jobs.some(TARGETS.secondNature.test),
    embrace: jobs.some(TARGETS.embrace.test),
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
    error = String(e);
  }
  const ms = Date.now() - t0;
  const jobs = result?.jobs ?? [];
  const h = hits(jobs);
  const found = [h.sn && "SN", h.embrace && "Embrace"].filter(Boolean).join("+") || "none";
  return {
    name,
    ms,
    found,
    sn: h.sn,
    embrace: h.embrace,
    jobCount: h.count,
    warnings: (result?.warnings ?? []).slice(0, 3),
    rejected: result?.rejected?.length ?? 0,
    meta: result?.meta,
    error,
  };
}

async function search(query, source = "web") {
  const provider = await createProviderAsync();
  try {
    const hits = await provider.search({
      query,
      source,
      role: "QA",
      freshnessHours: FRESHNESS,
    });
    return hits.filter((h) => /^https?:\/\//.test(h.url));
  } finally {
    await provider.close?.();
  }
}

async function runSequence(seq) {
  switch (seq.id) {
    case "verify-both-direct":
      return timed(seq.name, () =>
        verifyJobs({
          urls: [
            `https://jobs.ashbyhq.com/second-nature/${TARGETS.secondNature.id}`,
            EMBRACE_URL,
          ],
          freshness_hours: FRESHNESS,
        }),
      );

    case "expand-companies-both":
      return timed(seq.name, () =>
        expandBoards({
          companies: ["Second Nature", "Embrace Software Inc"],
          freshness_hours: FRESHNESS,
          roles: ROLES,
        }),
      );

    case "expand-companies-sn":
      return timed(seq.name, () =>
        expandBoards({
          companies: ["Second Nature"],
          freshness_hours: FRESHNESS,
          roles: ROLES,
        }),
      );

    case "expand-stale-pointer":
      return timed(seq.name, () =>
        expandBoards({
          urls: [STALE_SN_URL],
          freshness_hours: FRESHNESS,
          roles: ROLES_WIDE,
        }),
      );

    case "search-ashby-discovery-expand": {
      return timed(seq.name, async () => {
        const raw = await search("qa remote site:ashbyhq.com", "ashby");
        const ashbyUrls = raw.map((h) => h.url).filter((u) => /ashbyhq\.com/.test(u));
        if (!ashbyUrls.length) {
          return { jobs: [], warnings: ["search returned 0 ashby URLs"], meta: { searchHits: 0 } };
        }
        return expandBoards({
          urls: ashbyUrls.slice(0, 15),
          freshness_hours: FRESHNESS,
          roles: ROLES,
        });
      });
    }

    case "search-ashby-industry-expand": {
      return timed(seq.name, async () => {
        const raw = await search('site:ashbyhq.com "Resident Experience Platform" remote', "ashby");
        const urls = raw.map((h) => h.url).filter((u) => /ashbyhq\.com/.test(u));
        if (!urls.length) {
          return { jobs: [], warnings: ["industry search returned 0 URLs"] };
        }
        return expandBoards({ urls, freshness_hours: FRESHNESS, roles: ROLES });
      });
    }

    case "search-zoho-industry-verify": {
      return timed(seq.name, async () => {
        const raw = await search(
          'site:zohorecruit.com "450+ banks and credit unions"',
          "zoho",
        );
        const urls = raw.map((h) => h.url).filter((u) => /zohorecruit\.com/.test(u));
        if (!urls.length) {
          return { jobs: [], warnings: ["zoho industry search returned 0 URLs"] };
        }
        return verifyJobs({ urls: urls.slice(0, 10), freshness_hours: FRESHNESS });
      });
    }

    case "search-zoho-qa-verify": {
      return timed(seq.name, async () => {
        const raw = await search('"Senior QA Automation Engineer" site:zohorecruit.com', "zoho");
        const urls = raw.map((h) => h.url).filter((u) => /zohorecruit\.com/.test(u));
        return verifyJobs({
          urls: urls.length ? urls.slice(0, 10) : [EMBRACE_URL],
          freshness_hours: FRESHNESS,
        });
      });
    }

    case "verify-embrace-only":
      return timed(seq.name, () =>
        verifyJobs({ urls: [EMBRACE_URL], freshness_hours: FRESHNESS }),
      );

    case "delegated-best-practice": {
      return timed(seq.name, async () => {
        const allJobs = [];
        const warnings = [];
        // Ashby: industry pointer + expand
        const ashRaw = await search('site:ashbyhq.com "Triple Win" remote', "ashby");
        const ashUrls = ashRaw.map((h) => h.url).filter((u) => /second-nature|ashbyhq/.test(u));
        if (ashUrls.length) {
          const exp = await expandBoards({
            urls: ashUrls.slice(0, 10),
            freshness_hours: FRESHNESS,
            roles: ROLES,
          });
          allJobs.push(...exp.jobs);
          warnings.push(...exp.warnings);
        } else {
          warnings.push("no ashby industry hits; falling back to companies");
          const exp = await expandBoards({
            companies: ["Second Nature"],
            freshness_hours: FRESHNESS,
            roles: ROLES,
          });
          allJobs.push(...exp.jobs);
        }
        // Zoho: industry sweep + verify
        const zoRaw = await search(
          'site:zohorecruit.com "450+ banks and credit unions"',
          "zoho",
        );
        const zoUrls = zoRaw.map((h) => h.url).filter((u) => /zohorecruit\.com/.test(u));
        if (zoUrls.length) {
          const ver = await verifyJobs({
            urls: zoUrls.slice(0, 10),
            freshness_hours: FRESHNESS,
          });
          allJobs.push(...ver.jobs);
          warnings.push(...ver.warnings);
        }
        return { jobs: allJobs, warnings };
      });
    }

    case "discover-wellfound":
      return timed(seq.name, () =>
        discoverWellfound({ roles: ROLES, limit: 50 }).then(async (urls) => {
          if (!urls.length) return { jobs: [], warnings: ["wellfound returned 0 URLs"] };
          return verifyJobs({ urls: urls.slice(0, 20), freshness_hours: FRESHNESS });
        }),
      );

    case "find-jobs-ashby":
      return timed(seq.name, () =>
        Promise.race([
          findJobs({ roles: ROLES, sources: ["ashby"], freshness_hours: FRESHNESS, limit: 25 }),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error("timeout 120s")), 120_000),
          ),
        ]),
      );

    case "find-jobs-zoho":
      return timed(seq.name, () =>
        Promise.race([
          findJobs({ roles: ROLES, sources: ["zoho"], freshness_hours: FRESHNESS, limit: 25 }),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error("timeout 120s")), 120_000),
          ),
        ]),
      );

    default:
      throw new Error(`unknown sequence ${seq.id}`);
  }
}

const SEQUENCES = [
  { id: "verify-both-direct", name: "A verify_jobs (both URLs direct)" },
  { id: "expand-companies-both", name: "B expand_boards companies [SN, Embrace]" },
  { id: "expand-companies-sn", name: "C expand_boards companies [Second Nature]" },
  { id: "expand-stale-pointer", name: "D expand_boards stale SN Ashby pointer" },
  { id: "search-ashby-discovery-expand", name: "E scrape qa+ashby → expand_boards" },
  { id: "search-ashby-industry-expand", name: "F scrape Resident Experience → expand" },
  { id: "search-zoho-industry-verify", name: "G scrape zoho industry → verify_jobs" },
  { id: "search-zoho-qa-verify", name: "H scrape zoho title → verify_jobs" },
  { id: "verify-embrace-only", name: "I verify_jobs (Embrace URL only)" },
  { id: "delegated-best-practice", name: "J delegated: industry sweeps + expand/verify" },
  { id: "discover-wellfound", name: "K discover_wellfound → verify (control)" },
  { id: "find-jobs-ashby", name: "L find_jobs ashby-only (120s cap)" },
  { id: "find-jobs-zoho", name: "M find_jobs zoho-only (120s cap)" },
];

async function main() {
  process.env.BJS_SEARCH_PROVIDER = process.env.BJS_SEARCH_PROVIDER || "scrape";
  process.env.BJS_LOG_LEVEL = "error";

  const plan = buildSearchPlan({ roles: ROLES, freshness_hours: FRESHNESS, sources: ["ashby", "greenhouse", "lever", "zoho"] });
  console.log("=== Missed-jobs benchmark ===");
  console.log(`Provider: ${process.env.BJS_SEARCH_PROVIDER}`);
  console.log(`Freshness: ${FRESHNESS}h`);
  console.log(`Targets: ${TARGETS.secondNature.label}, ${TARGETS.embrace.label}`);
  console.log(`board_discovery sweeps (ashby+zoho): ${plan.board_discovery.filter((s) => ["ashby", "zoho"].includes(s.source)).length}`);
  console.log("");

  const results = [];
  for (const seq of SEQUENCES) {
    process.stderr.write(`Running ${seq.name}...\n`);
    const row = await runSequence(seq);
    results.push(row);
    const err = row.error ? ` ERROR: ${row.error}` : "";
    console.log(
      `${row.found.padEnd(12)} ${String(row.ms).padStart(7)}ms  ${row.jobCount} jobs  ${seq.name}${err}`,
    );
    if (row.warnings?.length) {
      for (const w of row.warnings) console.log(`           ! ${w.slice(0, 120)}`);
    }
  }

  console.log("\n=== Summary table ===");
  console.log("Found".padEnd(12) + "Time".padStart(8) + "  SN  Em  Jobs  Sequence");
  console.log("-".repeat(72));
  for (const r of results.sort((a, b) => {
    const score = (x) => (x.sn ? 2 : 0) + (x.embrace ? 1 : 0);
    return score(b) - score(a) || a.ms - b.ms;
  })) {
    console.log(
      `${r.found.padEnd(12)}${String(r.ms).padStart(7)}ms  ${r.sn ? "Y" : "n"}   ${r.embrace ? "Y" : "n"}   ${String(r.jobCount).padStart(3)}  ${r.name}`,
    );
  }

  const both = results.filter((r) => r.sn && r.embrace && !r.error);
  const fastestBoth = both.sort((a, b) => a.ms - b.ms)[0];
  console.log("\n=== Fastest sequence finding BOTH (excluding direct verify) ===");
  const blindBoth = both.filter((r) => !r.name.includes("direct"));
  if (blindBoth.length) {
    console.log(`${blindBoth[0].name} — ${blindBoth[0].ms}ms`);
  } else if (fastestBoth) {
    console.log(`${fastestBoth.name} — ${fastestBoth.ms}ms (includes direct URL)`);
  } else {
    console.log("None found both without errors.");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
