#!/usr/bin/env node
/**
 * Live contract check for every supported ATS.
 *
 * The unit tests stub the network, so they prove this code parses a *known*
 * response shape — they cannot notice when a platform moves an endpoint,
 * renames a field or stops publishing dates. This hits each one for real and
 * fails loudly when the contract changes.
 *
 * Deliberately not part of `npm test`: it needs network, it is slow, and a
 * third party being briefly down should not fail a build. Run it on a schedule
 * and before releases.
 *
 *   npm run check:ats            all sources
 *   npm run check:ats greenhouse just one
 */
import { expandBoards, type BoardSource } from "../src/core/expandBoards.js";

interface Probe {
  source: BoardSource;
  /** A board known to be live and to carry dated postings. */
  token: string;
  /** Employer name, for the failure message. */
  note: string;
}

const PROBES: Probe[] = [
  { source: "greenhouse", token: "gympass", note: "Wellhub" },
  { source: "lever", token: "weloglobal", note: "Welo Global" },
  { source: "ashby", token: "harvey", note: "Harvey" },
  { source: "smartrecruiters", token: "ADCEnergy", note: "ADC Energy" },
  { source: "breezy", token: "adbro", note: "ADBRO" },
  { source: "workday", token: "aderant.wd5/aderant_external_careers", note: "Aderant" },
  { source: "rippling", token: "adelaide", note: "Adelaide" },
  { source: "paylocity", token: "8759d8d9-b6f5-49b5-b817-f3c4f69a25ed", note: "ADC Therapeutics" },
  { source: "join", token: "accenture", note: "Accenture" },
  { source: "ultipro", token: "ada1005adamc/298dfc8d-0342-49c0-a4dc-8a2c3497b3bd", note: "ADAMC" },
  { source: "personio", token: "add2-gmbh", note: "add2 GmbH" },
  { source: "jobvite", token: "adeptgroup", note: "Adept Group" },
  { source: "adp", token: "33574b24-a1c3-467a-bbff-bb9062661715", note: "ADA Bureau" },
  { source: "dayforce", token: "acams", note: "ACAMS" },
];

interface Result {
  probe: Probe;
  postings: number;
  dated: number;
  titled: number;
  linked: number;
  error?: string;
}

async function check(probe: Probe): Promise<Result> {
  try {
    // A wide window and no salary lookup: this is about the board contract,
    // not about what happens to be fresh today.
    const result = await expandBoards({
      boards: [{ source: probe.source, token: probe.token }],
      freshness_hours: 24 * 365 * 5,
      limit: 200,
      defer_salary: true,
    });
    const jobs = result.jobs;
    return {
      probe,
      postings: result.meta.postings_seen,
      dated: jobs.filter((j) => j.posted_at).length,
      titled: jobs.filter((j) => j.title.trim()).length,
      linked: jobs.filter((j) => /^https?:\/\//.test(j.apply_url)).length,
    };
  } catch (error) {
    return { probe, postings: 0, dated: 0, titled: 0, linked: 0, error: String(error) };
  }
}

function verdict(r: Result): { ok: boolean; why: string } {
  if (r.error) return { ok: false, why: r.error.slice(0, 60) };
  if (r.postings === 0) return { ok: false, why: "board returned no postings" };
  if (r.dated === 0) return { ok: false, why: "no posting carried a date" };
  if (r.titled === 0) return { ok: false, why: "no posting carried a title" };
  if (r.linked === 0) return { ok: false, why: "no posting carried an apply URL" };
  return { ok: true, why: `${r.postings} postings, ${r.dated} dated` };
}

async function main() {
  const only = process.argv[2];
  const probes = only ? PROBES.filter((p) => p.source === only) : PROBES;
  if (!probes.length) {
    process.stderr.write(`no probe for "${only}". Known: ${PROBES.map((p) => p.source).join(", ")}\n`);
    process.exit(2);
  }

  const results: Result[] = [];
  // Sequential: these are other people's servers, and a burst helps nobody.
  for (const probe of probes) results.push(await check(probe));

  let failed = 0;
  for (const r of results) {
    const v = verdict(r);
    if (!v.ok) failed++;
    process.stdout.write(
      `${v.ok ? "ok  " : "FAIL"}  ${r.probe.source.padEnd(16)} ${r.probe.note.padEnd(18)} ${v.why}\n`,
    );
  }

  process.stdout.write(`\n${results.length - failed}/${results.length} sources healthy\n`);
  if (failed) {
    process.stdout.write(
      "A failure means the platform changed something, not that the board is quiet: " +
        "the window here is five years wide.\n",
    );
    process.exit(1);
  }
}

main().catch((error) => {
  process.stderr.write(`check:ats failed: ${String(error)}\n`);
  process.exit(1);
});
