import { readFileSync } from "node:fs";
const jobs = JSON.parse(readFileSync(process.argv[2], "utf8"));
const noSal = jobs.filter((j) => !j.salary);
const empty = noSal.filter((j) => !j.snippet || !j.snippet.trim());
console.log("no salary:", noSal.length, "of which empty snippet:", empty.length);
const bySrc = {};
for (const j of noSal) { const k = j.source; bySrc[k] ??= [0,0]; bySrc[k][0]++; if (!j.snippet?.trim()) bySrc[k][1]++; }
for (const [k,[a,b]] of Object.entries(bySrc).sort((x,y)=>y[1][0]-x[1][0]).slice(0,10))
  console.log(`  ${k}: ${a} no salary, ${b} with no snippet to read`);
console.log("\nUS postings with no salary (pay transparency makes many of these stated):");
const us = noSal.filter((j) => /United States|, us\b|, (CA|NY|WA|CO|IL|MA|TX|VA|NJ|MD)\b/i.test(j.location||""));
console.log("  ", us.length);
for (const j of us.slice(0,6)) console.log("   ", j.source, "|", j.company, "|", j.title, "|", j.apply_url.slice(0,72));
