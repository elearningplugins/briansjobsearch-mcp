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
import { postingIdentity } from "../src/core/postingIdentity.js";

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
  reachable: boolean;
  sharedIds?: number;
  warnings: string[];
  error?: string;
}

async function check(probe: Probe): Promise<Result> {
  try {
    // A wide window and no salary lookup: this is about the board contract, not about what happens to be fresh today.
    const result = await expandBoards({
      boards: [{ source: probe.source, token: probe.token }],
      freshness_hours: 24 * 365 * 5,
      limit: 200,
      defer_salary: true,
      group_requisitions: false,
    });
    const jobs = result.jobs;
    const links = [...new Set(jobs.flatMap((j) => [j.apply_url, ...(j.alternate_urls ?? [])]))];
    const ids = links.flatMap((link) => {
      const identity = postingIdentity(link);
      return identity ? [`${identity.namespace} ${identity.id}`] : [];
    });
    return {
      probe,
      postings: result.meta.postings_seen,
      dated: jobs.filter((j) => j.posted_at).length,
      titled: jobs.filter((j) => j.title.trim()).length,
      linked: jobs.filter((j) => /^https?:\/\//.test(j.apply_url)).length,
      reachable: result.meta.boards.some((b) => b.reachable),
      warnings: result.warnings,
      // One board's links are separate openings, so two that read as one id mean the identity parser is wrong for this platform.
      sharedIds: ids.length - new Set(ids).size,
    };
  } catch (error) {
    return { probe, postings: 0, dated: 0, titled: 0, linked: 0, reachable: false, warnings: [], error: String(error) };
  }
}

/** What a probe found. Only a parser gap, a broken contract or a crash is evidence about this code; blocked, unreachable and empty are evidence about this network or this board. */
type Outcome = "healthy" | "empty" | "blocked" | "unreachable" | "unparseable" | "contract" | "error";

const FAILS: ReadonlySet<Outcome> = new Set(["unparseable", "contract", "error"]);

function verdict(r: Result): { outcome: Outcome; why: string } {
  const said = (pattern: RegExp) => r.warnings.some((w) => pattern.test(w));
  if (r.error) return { outcome: "error", why: r.error.slice(0, 80) };
  if (said(/could not parse/))
    return { outcome: "unparseable", why: "answered in markup the reader does not understand" };
  if (said(/rate-limited|server error \(5xx\)/))
    return { outcome: "blocked", why: "refused or failed from this network" };
  if (!r.reachable)
    return { outcome: "unreachable", why: "board did not answer; blocked here, or the probe token is stale" };
  if (r.postings === 0) return { outcome: "empty", why: "board answered with no postings; pick a busier probe board" };
  if (r.titled === 0) return { outcome: "contract", why: "no posting carried a title" };
  if (r.linked === 0) return { outcome: "contract", why: "no posting carried an apply URL" };
  if (r.sharedIds) return { outcome: "contract", why: `${r.sharedIds} link(s) read as the id of another posting` };
  if (r.dated === 0 && said(/refused this network/)) {
    return { outcome: "blocked", why: `${r.postings} postings, but every date page refused this network` };
  }
  if (r.dated === 0) return { outcome: "contract", why: "no posting carried a date" };
  return { outcome: "healthy", why: `${r.postings} postings, ${r.dated} dated` };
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

  const tally = new Map<Outcome, number>();
  for (const r of results) {
    const v = verdict(r);
    tally.set(v.outcome, (tally.get(v.outcome) ?? 0) + 1);
    process.stdout.write(
      `${v.outcome.toUpperCase().padEnd(12)} ${r.probe.source.padEnd(16)} ${r.probe.note.padEnd(18)} ${v.why}\n`,
    );
  }

  process.stdout.write(`\n${[...tally].map(([outcome, n]) => `${n} ${outcome}`).join(", ")} of ${results.length}\n`);
  const failing = [...tally].filter(([outcome]) => FAILS.has(outcome)).reduce((sum, [, n]) => sum + n, 0);
  if (tally.get("blocked") || tally.get("unreachable") || tally.get("empty")) {
    process.stdout.write(
      "Blocked, unreachable and empty probes say nothing about the platform's contract: rerun from another network, or replace a stale probe board, before concluding anything.\n",
    );
  }
  if (failing) {
    process.stdout.write("Unparseable, contract and error outcomes mean the reader needs work.\n");
    process.exit(1);
  }
}

main().catch((error) => {
  process.stderr.write(`check:ats failed: ${String(error)}\n`);
  process.exit(1);
});
