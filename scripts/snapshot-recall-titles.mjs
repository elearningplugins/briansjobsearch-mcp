#!/usr/bin/env node
// Snapshots posting titles from a fixed sample of public Greenhouse, Ashby and Lever boards into test/fixtures/recall/postings.json.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const TARGET = Number(process.argv[2] ?? 4000);
const PER_BOARD = 60;
const GAP_MS = 400;
const INDUSTRIES = [
  "computer software",
  "internet",
  "information technology and services",
  "financial services",
  "hospital & health care",
  "biotechnology",
  "computer games",
  "construction",
  "mechanical or industrial engineering",
  "",
];
const OUT = new URL("../test/fixtures/recall/postings.json", import.meta.url);

const catalog = JSON.parse(gunzipSync(readFileSync(new URL("../data/catalog/boards-v1.json.gz", import.meta.url))));
const hash = (value) => createHash("sha1").update(value).digest("hex");
const boards = catalog.rows
  .filter(
    ([source, , , industry]) => ["greenhouse", "ashby", "lever"].includes(source) && INDUSTRIES.includes(industry),
  )
  .map(([source, token, , industry]) => ({ source, token, industry, key: hash(`${source}:${token}`) }))
  .sort((a, b) => a.key.localeCompare(b.key));

// Each board's API URL and how to read its postings' ids and titles.
const READERS = {
  greenhouse: {
    url: (t) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs`,
    jobs: (d) => (d.jobs ?? []).map((j) => [j.id, j.title]),
  },
  ashby: {
    url: (t) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
    jobs: (d) => (d.jobs ?? []).map((j) => [j.id, j.title]),
  },
  lever: {
    url: (t) => `https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`,
    jobs: (d) => (Array.isArray(d) ? d : []).map((j) => [j.id, j.text]),
  },
};

const postings = [];
const perIndustry = new Map();
const industryCap = Math.ceil(TARGET / INDUSTRIES.length) * 2;
for (const board of boards) {
  if (postings.length >= TARGET) break;
  if ((perIndustry.get(board.industry) ?? 0) >= industryCap) continue;
  const reader = READERS[board.source];
  try {
    const response = await fetch(reader.url(board.token), {
      headers: { "user-agent": "recall-fixture-snapshot", accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const jobs = reader
        .jobs(await response.json())
        .filter(([id, title]) => id && typeof title === "string" && title.trim())
        .slice(0, PER_BOARD);
      for (const [id, title] of jobs)
        postings.push({ id: `${board.source}:${board.token}:${id}`, title: title.trim() });
      perIndustry.set(board.industry, (perIndustry.get(board.industry) ?? 0) + jobs.length);
      process.stderr.write(`${board.source}/${board.token}: ${jobs.length} (total ${postings.length})\n`);
    }
  } catch (error) {
    process.stderr.write(`${board.source}/${board.token}: ${error}\n`);
  }
  await new Promise((resolve) => setTimeout(resolve, GAP_MS));
}

mkdirSync(new URL(".", OUT), { recursive: true });
const snapshot = { taken_at: new Date().toISOString().slice(0, 10), postings: postings.slice(0, TARGET) };
writeFileSync(OUT, `${JSON.stringify(snapshot, null, 0).replace(/\},\{/g, "},\n{")}\n`);
process.stderr.write(`wrote ${snapshot.postings.length} postings\n`);
