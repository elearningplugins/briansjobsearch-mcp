import { httpFetch, httpText, httpTextPrefix, RateLimitedError } from "./http.js";
import { list, rec, records, text } from "./json.js";
import { sleep } from "./pacer.js";
import { log } from "../log.js";
import type { BoardRef, BoardSource } from "./expandBoards.js";
import {
  assertZohoHost,
  isZohoCareersPortal,
  parseZohoJobsList,
  splitZohoToken,
  zohoHost,
  zohoPublishedJobs,
  zohoStatedName,
} from "./zoho.js";
import { lookupByName, loadCatalog } from "./catalog.js";
import { recordLearnedBoards, type BoardSighting } from "./learnedBoards.js";
import type { CatalogRow } from "./catalog.js";
import { relatedCompany, sameCompany } from "./boardIdentity.js";
import { decodeEntities } from "./entities.js";
import { GEM_API, gemBoardName } from "./gem.js";

/** Finds a named company's board by probing the tokens it would have, since no platform publishes a board index. */

/** A token worth probing, and whether it spells the whole name or only the name's first word. */
interface TokenGuess {
  token: string;
  whole: boolean;
}

function tokenGuesses(company: string): TokenGuess[] {
  const cleaned = company
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const words = cleaned.split(" ");
  // Legal suffixes are almost never part of a board token.
  const trimmed = words.filter((w) => !["inc", "llc", "ltd", "corp", "co", "gmbh", "plc", "the"].includes(w));
  const base = trimmed.length ? trimmed : words;
  const joined = base.join("");

  const guesses: TokenGuess[] = [
    // A division name runs together: "Alteva RCM" is served at "altevarcm", not "alteva".
    { token: joined, whole: true },
    { token: base.join("-"), whole: true },
    // The first word alone finds "Palantir Technologies" at "palantir", and found Hello Starling a stranger's board.
    { token: base[0], whole: base.length === 1 },
  ];
  // Boards add a suffix back to claim a name already taken: "Machinify" is served at "machinifyinc".
  for (const suffix of ["inc", "careers", "jobs", "hq"]) guesses.push({ token: joined + suffix, whole: true });

  const seen = new Set<string>();
  return guesses.filter(({ token }) => {
    if (token.length < 2 || seen.has(token)) return false;
    seen.add(token);
    return true;
  });
}

/** A multi-word name's first word as a token, the guess that lands on strangers; undefined for one word. */
export function firstWordToken(company: string): string | undefined {
  return tokenGuesses(company).find((g) => !g.whole)?.token;
}

/** How token-shaped a company name can be written, best guess first. */
export function tokenCandidates(company: string): string[] {
  return tokenGuesses(company).map(({ token }) => token);
}

/** Platforms that answer "does this board exist?" in one request; Zoho's answer is a page with `input#jobs`. */
export type ProbeableSource = Extract<
  BoardSource,
  "greenhouse" | "lever" | "ashby" | "bamboohr" | "workable" | "zoho" | "gem"
>;

/** Every platform the resolver can ask about a token. */
const PROBEABLE = new Set<string>(["greenhouse", "lever", "ashby", "bamboohr", "workable", "zoho", "gem"]);

const PROBES: Record<Exclude<ProbeableSource, "zoho">, (token: string) => string> = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs`,
  lever: (t) => `https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
  // Workable's own search pages never name the account, so a name probe is the only way in from one of those URLs.
  workable: (t) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(t)}?details=true`,
  // An unknown BambooHR subdomain fails in DNS rather than returning 404, and BambooHR has no board index at all.
  bamboohr: (t) => `https://${encodeURIComponent(t)}.bamboohr.com/careers/list`,
  gem: (t) => `${GEM_API}/${encodeURIComponent(t)}/job_posts/`,
};

/** Why a board was probed: the company dataset or a contributed row lists it, or its token spells the name. */
export type ProbeBasis = "dataset" | "catalog" | "whole name" | "first word";

/** What says a board is the company's: its own name, or, when it states none, the catalog or the whole name. */
export type ResolvedBy = "board name" | "catalog" | "whole name";

export interface ResolvedBoard extends BoardRef {
  /** The name the caller asked for. */
  company: string;
  /** The name the board states about itself, or the asked name when the board states none. */
  name: string;
  resolved_by: ResolvedBy;
  /** Postings the probe saw; absent for a board taken from the list on a platform the resolver cannot probe, read in full later anyway. */
  postings?: number;
}

/** A board that answered to a name but was not used, because it names someone else or nothing says whose it is. */
export interface RejectedBoard extends BoardRef {
  company: string;
  /** The name the board states about itself; "" when it states none and the token was only the name's first word. */
  name: string;
}

export interface ResolveResult {
  boards: ResolvedBoard[];
  /** Names that matched no board on any platform, so the caller can say so. */
  unresolved: string[];
  /** Boards that exist but were not taken as the company's, so the caller can say which and why. */
  rejected: RejectedBoard[];
  /** Names whose listed boards disagree on industry or country, so they may be different employers; every board is still kept. */
  ambiguous?: Array<{
    company: string;
    boards: Array<{ source: string; token: string; industry: string; country: string }>;
  }>;
  attempts: number;
}

/** Candidates in order, cut into rounds in which no platform is asked twice. */
function probeRounds<T extends { source: string }>(candidates: T[]): T[][] {
  const rounds: T[][] = [];
  let current: T[] = [];
  for (const candidate of candidates) {
    if (current.some((c) => c.source === candidate.source)) {
      rounds.push(current);
      current = [];
    }
    current.push(candidate);
  }
  if (current.length) rounds.push(current);
  return rounds;
}

/** Pause between probe rounds, so resolving a list of names is not a burst. */
const PROBE_INTERVAL_MS = 300;

/** Boards to probe for a company, catalogued ones first; one on a platform with no probe could not be confirmed. */
export function probeCandidates(
  company: string,
  sources: ProbeableSource[],
  catalog: CatalogRow[] = loadCatalog(),
): Array<{ source: ProbeableSource; token: string; basis: ProbeBasis; listed: boolean }> {
  const probeable = new Set<string>(sources);
  const out: Array<{ source: ProbeableSource; token: string; basis: ProbeBasis; listed: boolean }> = [];
  const seen = new Set<string>();
  // Whether a list row named it is kept apart from the basis, which says how much confirming it needs: a listed first-word token is still the list's.
  const push = (source: ProbeableSource, token: string, basis: ProbeBasis, listed = false) => {
    const key = `${source}:${token}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ source, token, basis, listed });
  };

  const firstWord = firstWordToken(company);
  // The catalog only reorders: every blind guess is still tried behind it, because the catalog is a partial list.
  for (const row of lookupByName(company, catalog)) {
    if (!probeable.has(row.source)) continue;
    // The lookup folds accents and symbols, so a row listed under another employer's name ("Cubic³" for "Cubic") vouches for nothing.
    if (row.name && !sameCompany(company, row.name)) continue;
    const source = row.source as ProbeableSource;
    // Only the company dataset gives a row an industry or country, and it pairs companies with boards independently.
    if (row.industry || row.country) {
      push(source, row.token, "dataset", true);
      continue;
    }
    // A contributed row whose token is the name's first word is a promoted guess (#95); "summit:eu" is "summit".
    const base = source === "zoho" ? splitZohoToken(row.token)[0] : row.token;
    push(source, row.token, base === firstWord ? "first word" : "catalog", true);
  }
  for (const { token, whole } of tokenGuesses(company)) {
    for (const source of sources) push(source, token, whole ? "whole name" : "first word");
  }
  return out;
}

/** Asks whether a board exists: null if not, else its posting count and the answer to read a name from. */
async function probeBoard(
  source: ProbeableSource,
  token: string,
): Promise<{ postings: number; answer: unknown; region?: "eu" } | null> {
  if (source === "zoho") {
    // `#jobs` ends the page, so it is read whole; an unknown subdomain gets a ~2.6KB catch-all, a portal ~1.8MB.
    const host = zohoHost(token);
    // A catalog or learned row can carry a custom domain, which must resolve publicly before it is asked anything.
    await assertZohoHost(host);
    const page = await httpText(`https://${host}/jobs/Careers`, { timeoutMs: 10_000, retries: 0, publicOnly: true });
    if (!page.ok || !isZohoCareersPortal(page.text)) return null;
    return { postings: zohoPublishedJobs(parseZohoJobsList(page.text)).length, answer: page.text };
  }
  let response = await httpFetch(PROBES[source](token), { timeoutMs: 10_000, retries: 0 });
  let region: "eu" | undefined;
  // Lever's EU customers answer only on the EU instance, under the same token, so any failure on the global one is asked there too.
  if (source === "lever" && !response.ok) {
    response = await httpFetch(PROBES.lever(token).replace("//api.lever.co/", "//api.eu.lever.co/"), {
      timeoutMs: 10_000,
      retries: 0,
    });
    region = "eu";
  }
  if (!response.ok) return null;
  const answer: unknown = await response.json();
  // BambooHR names the array "result". An empty board still resolves: the company is not hiring today.
  const listed = Array.isArray(answer) ? answer : list(rec(answer).jobs ?? rec(answer).result);
  return { postings: listed.length, answer, ...(region ? { region } : {}) };
}

const NAME_FETCH = { timeoutMs: 10_000, retries: 0 };

/** Ashby's board page embeds its organization as JSON, a few kilobytes in. */
const ASHBY_ORGANIZATION = /"organization":\{[^{}]*?"name":("(?:[^"\\]|\\.)*")/;

/** The name a board states, from the probe's answer or one small request; "" when it states none or fails. */
async function boardStatedName(
  source: ProbeableSource,
  token: string,
  answer: unknown,
  region?: "eu",
): Promise<string> {
  const t = encodeURIComponent(token);
  try {
    switch (source) {
      case "greenhouse": {
        const fromJobs =
          records(rec(answer).jobs)
            .map((job) => text(job.company_name).trim())
            .find(Boolean) ?? "";
        if (fromJobs) return fromJobs;
        // An empty board has no jobs to read a name from, but its own record still names it.
        const response = await httpFetch(`https://boards-api.greenhouse.io/v1/boards/${t}`, NAME_FETCH);
        return response.ok ? text(rec(await response.json()).name).trim() : "";
      }
      case "workable":
        return text(rec(answer).name).trim();
      case "lever": {
        // The title is the first thing on a hosted board page that can run to a megabyte.
        const page = await httpTextPrefix(`https://${region === "eu" ? "jobs.eu.lever.co" : "jobs.lever.co"}/${t}`, {
          ...NAME_FETCH,
          enough: (html) => html.includes("</title>"),
        });
        return page.ok ? decodeEntities(page.text.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "").trim() : "";
      }
      case "ashby": {
        const page = await httpTextPrefix(`https://jobs.ashbyhq.com/${t}`, {
          ...NAME_FETCH,
          enough: (html) => ASHBY_ORGANIZATION.test(html),
        });
        const literal = page.ok ? page.text.match(ASHBY_ORGANIZATION)?.[1] : undefined;
        return literal ? text(JSON.parse(literal)).trim() : "";
      }
      case "bamboohr": {
        const response = await httpFetch(`https://${t}.bamboohr.com/careers/company-info`, NAME_FETCH);
        return response.ok ? text(rec(rec(await response.json()).result).name).trim() : "";
      }
      case "zoho":
        return zohoStatedName(text(answer));
      case "gem":
        return await gemBoardName(token);
    }
  } catch (error) {
    log.debug("board name lookup failed", { source, token, error: String(error) });
    return "";
  }
}

/** On what evidence a board is the company's; null if it names another, or names none and a first word matched. */
export function confirmBoard(company: string, stated: string, basis: ProbeBasis): ResolvedBy | null {
  if (sameCompany(company, stated)) return "board name";
  // The dataset's pairing stands on its own, as before: CredPal's board calls itself "Crednet Technologies Limited".
  if (basis === "dataset") return "catalog";
  if (!stated) return basis === "first word" ? null : basis;
  // A contributed row still vouches for a board that spells the name its own way ("AIB"), but not for a stranger's.
  return basis === "catalog" && relatedCompany(company, stated) ? "catalog" : null;
}

/** Resolves company names to boards, reporting names that resolve nowhere rather than dropping them. */
export async function resolveBoards(
  companies: string[],
  sources: ProbeableSource[] = ["greenhouse", "lever", "ashby", "workable", "bamboohr", "zoho", "gem"],
  catalog: CatalogRow[] = loadCatalog(),
): Promise<ResolveResult> {
  const boards: ResolvedBoard[] = [];
  const unresolved: string[] = [];
  const rejected: RejectedBoard[] = [];
  const ambiguous: NonNullable<ResolveResult["ambiguous"]> = [];
  const sightings: BoardSighting[] = [];
  let attempts = 0;

  for (const company of companies.map((c) => c.trim()).filter(Boolean)) {
    let found = false;
    // The company dataset's boards on platforms no probe reaches (Workday, UltiPro…) are read as they are; a blind guess beside them found Guidehouse an empty Workable board instead of its Workday one.
    const listed = new Set<string>();
    const firstBoard = boards.length;
    const named = lookupByName(company, catalog);
    for (const row of named) {
      // Only the company dataset's pairing is trusted unprobed; a bare imported row named "Amazon" on Breezy is someone else's (#95).
      if (PROBEABLE.has(row.source) || !(row.industry || row.country)) continue;
      // Under the company's own name only: the lookup folds accents, so "Dürr Group" would otherwise be handed Dörr Group's board unread.
      if (!sameCompany(company, row.name)) continue;
      const key = `${row.source}:${row.token.toLowerCase()}`;
      if (listed.has(key)) continue;
      listed.add(key);
      boards.push({ source: row.source, token: row.token, company, name: row.name || company, resolved_by: "catalog" });
    }
    // One round asks each platform at most once and asks them together, since they are different hosts; rounds stay paced, so no host sees a burst. One at a time, a name nobody uses took close to a minute.
    // A platform that throttled once is not asked again for this name: every later probe there would wait out the throttle and still be refused.
    const throttled = new Set<string>();
    // With a listed board in hand, only the list's own rows are probed, never a guess from the name.
    const candidates = probeCandidates(company, sources, catalog).filter(
      (candidate) => !listed.size || candidate.listed,
    );
    for (const all of probeRounds(candidates)) {
      const round = all.filter(({ source }) => !throttled.has(source));
      if (!round.length) continue;
      if (attempts > 0) await sleep(PROBE_INTERVAL_MS);
      attempts += round.length;
      const answers = await Promise.all(
        round.map(({ source, token }) =>
          probeBoard(source, token).catch((error: unknown) => {
            if (error instanceof RateLimitedError) throttled.add(source);
            log.debug("board probe failed", { company, source, token, error: String(error) });
            return null;
          }),
        ),
      );
      for (const [at, { source, token, basis }] of round.entries()) {
        const hit = answers[at];
        if (!hit) continue;
        // A board that exists is not yet the company's: "Amazon" landed on AudioTronix's portal (#95).
        const stated = await boardStatedName(source, token, hit.answer, hit.region);
        const resolvedBy = confirmBoard(company, stated, basis);
        if (!resolvedBy) {
          rejected.push({ source, token, company, name: stated });
          log.info("rejected board", { company, source, token, stated });
          continue;
        }
        boards.push({
          source,
          token,
          company,
          name: stated || company,
          resolved_by: resolvedBy,
          postings: hit.postings,
          // Kept so the board is read on the Lever instance that answered rather than found again.
          ...(hit.region ? { region: hit.region } : {}),
        });
        sightings.push({ source, token, name: stated || company, nameFromBoard: Boolean(stated) });
        log.info("resolved board", { company, source, token, stated, postings: hit.postings });
        found = true;
        break;
      }
      if (found) break;
    }
    if (!found && !listed.size) unresolved.push(company);
    // Judged on every board taken for the name, probed or not; kept, since any may be the one meant, but named: "AD Solutions" is a German biogas firm and a US office supplier.
    const classified = boards.slice(firstBoard).flatMap(({ source, token }) => {
      const row = named.find(
        (r) => r.source === source && r.token.toLowerCase() === token.toLowerCase() && (r.industry || r.country),
      );
      return row ? [{ source, token, industry: row.industry, country: row.country }] : [];
    });
    if (new Set(classified.map((b) => `${b.industry}|${b.country}`)).size > 1)
      ambiguous.push({ company, boards: classified });
  }

  // Only confirmed boards are remembered, under the name the board states, which outranks a name guessed earlier.
  recordLearnedBoards(sightings);
  // A board turned away is never learned, but one learned earlier under a searched-for name takes its own.
  recordLearnedBoards(
    rejected.filter((r) => r.name).map(({ source, token, name }) => ({ source, token, name, nameFromBoard: true })),
    { knownOnly: true },
  );

  return { boards, unresolved, rejected, ...(ambiguous.length ? { ambiguous } : {}), attempts };
}
