#!/usr/bin/env node
/**
 * Live end-to-end MCP smoke: delegated pipeline only (expand_boards, verify_jobs,
 * plan_search, render_report). Never calls find_jobs unless you opt in with
 * BJS_LIVE_SMOKE_FIND_JOBS=1 and BRAVE_API_KEY. Always passes open: false to
 * render_report so smoke does not pop a browser tab.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function connectInMemory() {
  const { createServer } = await import(join(root, "dist/src/mcp/index.js"));
  const server = createServer();
  const client = new Client({ name: "live-smoke", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: () => Promise.all([client.close(), server.close()]),
  };
}

async function callTool(client, name, args) {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const ms = Date.now() - started;
  const text = result.content?.find((c) => c.type === "text")?.text ?? "";
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text.slice(0, 200);
  }
  return { name, ms, isError: result.isError === true, parsed, rawLen: text.length };
}

function ok(label, detail) {
  console.log(`  ✓ ${label}${detail ? `: ${detail}` : ""}`);
}

function fail(label, detail) {
  console.log(`  ✗ ${label}${detail ? `: ${detail}` : ""}`);
}

async function runInMemorySmoke() {
  console.log("\n=== In-memory MCP (live network) ===\n");
  const { client, close } = await connectInMemory();
  const results = [];

  try {
    const init = await client.getServerVersion();
    ok("initialize", `${init.name} ${init.version}`);

    const catalog = await callTool(client, "catalog_boards", {
      sources: ["greenhouse"],
      country: "united states",
      limit: 2,
      offset: 10,
    });
    results.push(catalog);
    if (catalog.isError) {
      fail("catalog_boards", JSON.stringify(catalog.parsed).slice(0, 120));
      return results;
    }
    const boards = catalog.parsed.boards;
    ok("catalog_boards", `${boards.length} boards (total ${catalog.parsed.total})`);

    const expand = await callTool(client, "expand_boards", {
      urls: ["https://job-boards.greenhouse.io/stripe/jobs"],
      include_undated: true,
      freshness_hours: 24 * 365,
      include_salary: false,
      limit: 5,
    });
    results.push(expand);
    if (expand.isError) {
      fail("expand_boards", JSON.stringify(expand.parsed).slice(0, 200));
    } else {
      const jobs = expand.parsed.jobs ?? [];
      const reachable = expand.parsed.meta?.boards?.filter((b) => b.reachable)?.length ?? 0;
      ok("expand_boards", `${jobs.length} jobs from stripe greenhouse (${expand.ms}ms)`);
      if (jobs[0]) {
        console.log(`    sample: ${jobs[0].title} @ ${jobs[0].company_name ?? "?"}`);
      }

      if (jobs[0]?.apply_url) {
        const verify = await callTool(client, "verify_jobs", {
          urls: [jobs[0].apply_url],
          freshness_hours: 24 * 365,
        });
        results.push(verify);
        if (verify.isError) {
          fail("verify_jobs", JSON.stringify(verify.parsed).slice(0, 200));
        } else {
          const v = verify.parsed.jobs?.[0];
          ok(
            "verify_jobs",
            v
              ? `${v.title} live=${v.live} posted_at=${v.posted_at ?? "n/a"} (${verify.ms}ms)`
              : `no job returned (${verify.ms}ms)`,
          );
        }
      } else {
        fail("verify_jobs", "skipped — expand_boards returned no apply_url");
      }
    }

    const plan = await callTool(client, "plan_search", {
      roles: ["QA Engineer"],
      freshness_hours: 24,
      use_catalog: false,
      full_sweep: false,
    });
    results.push(plan);
    if (plan.isError) fail("plan_search", JSON.stringify(plan.parsed).slice(0, 120));
    else ok("plan_search", `${plan.parsed.searches?.length ?? 0} searches (${plan.ms}ms)`);

    const report = await callTool(client, "render_report", {
      jobs: [
        {
          title: "Live smoke test job",
          company: "Smoke Co",
          apply_url: "https://example.com/jobs/1",
          source: "greenhouse",
        },
      ],
      title: "MCP live smoke",
      open: false, // never pop a browser during automated smoke
    });
    results.push(report);
    if (report.isError) {
      fail("render_report", JSON.stringify(report.parsed).slice(0, 120));
    } else {
      const path = report.parsed.path ?? report.parsed.report_path;
      const html = path ? readFileSync(path, "utf8") : "";
      ok("render_report", path ? `${path} (${html.includes("Live smoke") ? "content ok" : "missing title"})` : "no path");
    }

    // find_jobs is NOT part of the delegated pipeline and must not run in smoke
    // tests: with no BRAVE_API_KEY the server auto-detects CDP Chrome on :9333
    // (extension dev session) and drives Google in that window.
    if (process.env.BJS_LIVE_SMOKE_FIND_JOBS === "1" && process.env.BRAVE_API_KEY) {
      const find = await callTool(client, "find_jobs", {
        roles: ["QA Engineer"],
        sources: ["greenhouse"],
        freshness_hours: 24,
        use_catalog: false,
        expand_boards: false,
        limit: 3,
      });
      results.push(find);
      if (find.isError) fail("find_jobs", JSON.stringify(find.parsed).slice(0, 200));
      else ok("find_jobs", `${find.parsed.jobs?.length ?? 0} jobs (${find.ms}ms)`);
    } else {
      console.log("  · find_jobs skipped (delegated pipeline only; set BJS_LIVE_SMOKE_FIND_JOBS=1 + BRAVE_API_KEY to opt in)");
    }

    const badSweep = await callTool(client, "sweep_results", { sweep_id: "not-a-real-uuid" });
    results.push(badSweep);
    if (badSweep.isError) ok("sweep_results error contract", "isError=true on bad id");
    else fail("sweep_results error contract", "expected isError");
  } finally {
    await close();
  }

  return results;
}

async function runStdioSmoke() {
  console.log("\n=== Stdio binary smoke ===\n");
  const serverPath = join(root, "dist/src/mcp/index.js");
  const transport = new StdioClientTransport({
    command: "node",
    args: [serverPath],
  });
  const client = new Client({ name: "live-smoke-stdio", version: "0" });
  await client.connect(transport);
  try {
    const ver = await client.getServerVersion();
    ok("stdio initialize", `${ver.name} ${ver.version}`);
    const { tools } = await client.listTools();
    ok("stdio tools/list", `${tools.length} tools`);
    const list = await callTool(client, "list_sources", {});
    if (list.isError) fail("stdio list_sources", JSON.stringify(list.parsed).slice(0, 80));
    else ok("stdio list_sources", `${list.parsed.sources?.length ?? "?"} sources`);
  } finally {
    await client.close();
  }
}

const inMemory = await runInMemorySmoke();
await runStdioSmoke();

const errors = inMemory.filter((r) => r.isError && r.name !== "sweep_results");
console.log("\n=== Summary ===");
if (errors.length === 0) {
  console.log("All live checks passed.");
  process.exit(0);
} else {
  console.log(`${errors.length} check(s) failed: ${errors.map((e) => e.name).join(", ")}`);
  process.exit(1);
}
