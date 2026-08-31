import { writeFileSync } from "node:fs";
import { catalogSweep } from "./dist/src/core/catalogSweep.js";
import { vendorSearch } from "./dist/src/core/vendorSearch.js";
const ROLES = ["QA Engineer","QA Automation Engineer","SDET","Software Engineer in Test",
  "Test Engineer","Quality Assurance Engineer","Quality Engineer","Test Automation Engineer"];
const out = [];
const v = await vendorSearch({ roles: ROLES, freshness_hours: 720, limit: 400, budget_ms: 90000 });
out.push(...v.jobs);
const s = await catalogSweep({ roles: ROLES, freshness_hours: 720, limit: 3000, concurrency: 12, budget_ms: 300000 });
out.push(...s.jobs);
writeFileSync(process.env.OUT, JSON.stringify(out));
console.error("total", out.length);
