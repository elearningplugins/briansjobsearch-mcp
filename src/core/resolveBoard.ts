import { httpFetch, httpText } from "./http.js";
import { sleep } from "./pacer.js";
import { log } from "../log.js";
import type { BoardRef, BoardSource } from "./expandBoards.js";
import { isZohoCareersPortal, parseZohoJobsList, zohoPublishedJobs } from "./zoho.js";

/**
 * Finds the board a named company posts on, by trying the token it would have.
 *
 * expand_boards reads a whole board, but only once it knows the token — and
 * tokens come from search results. That leaves a hole with a sharp edge: a
 * company whose *indexed* postings do not match your query is invisible, and so
 * is everything on its board, however well it matches. Alteva RCM demonstrated
 * it exactly. Its Greenhouse board carries 39 postings, almost all medical
 * coding and accounts-receivable roles, so no QA search ever surfaced the
 * company. Two QA roles went up and were unreachable, not because the board was
 * hard to read, but because nothing had ever revealed the token "altevarcm".
 *
 * There is no way to enumerate boards: Greenhouse serves no board index and no
 * sitemap (both 404), Lever and Ashby likewise. So when a person already knows
 * the company — they saw a posting, someone mentioned it, they want to work
 * there — asking for the token by name is the only route, and a far better one
 * than hoping search reveals it.
 *
 * Stateless by construction, like the rest of discovery: nothing is stored, and
 * each name is resolved by asking the ATS whether that board exists.
 *
 * BambooHR is included because it is the widest of these by some way — a survey
 * of published boards found more of them than of Greenhouse — and it has no
 * index whatsoever, so resolving a name is not merely the better route in but
 * the only one.
 */

/** How token-shaped a company name can be written. */
export function tokenCandidates(company: string): string[] {
  const cleaned = company
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const words = cleaned.split(" ");
  // Legal suffixes are almost never part of a board token.
  const trimmed = words.filter((w) => !["inc", "llc", "ltd", "corp", "co", "gmbh", "plc", "the"].includes(w));
  const base = (trimmed.length ? trimmed : words);

  const joined = base.join("");
  const hyphenated = base.join("-");
  const first = base[0];

  const out = [joined, hyphenated, first];
  // A company that trades under a division name often registers the two run
  // together — "Alteva RCM" is served at "altevarcm", not "alteva".
  if (base.length > 1) out.push(first + base.slice(1).join(""));
  // Suffixes are stripped above because they are usually absent from a token,
  // but plenty of boards add one back to claim a name already taken:
  // "Machinify" is served at "machinifyinc", and "machinify" 404s. Stripping
  // alone found Alteva and missed Machinify, so try both directions.
  for (const suffix of ["inc", "careers", "jobs", "hq"]) {
    out.push(joined + suffix);
  }
  return [...new Set(out.filter((t) => t && t.length >= 2))];
}

/**
 * Only the platforms that answer "does this board exist?" in one cheap request.
 * The rest have no such endpoint, so a name cannot be probed against them.
 *
 * Zoho has no JSON existence API; a Careers HTML page with `input#jobs` is the
 * signal (DNS failure / missing blob = not a portal).
 */
export type ProbeableSource = Extract<
  BoardSource,
  "greenhouse" | "lever" | "ashby" | "bamboohr" | "zoho"
>;

const PROBES: Record<Exclude<ProbeableSource, "zoho">, (token: string) => string> = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs`,
  lever: (t) => `https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
  // BambooHR gives every company its own subdomain, so a name that is not a
  // board fails to resolve in DNS rather than returning 404. That is a cleaner
  // signal than most, and it matters here: BambooHR is the largest platform
  // with no board index at all, so a name is the only way in.
  bamboohr: (t) => `https://${encodeURIComponent(t)}.bamboohr.com/careers/list`,
};

export interface ResolvedBoard extends BoardRef {
  company: string;
  postings: number;
}

export interface ResolveResult {
  boards: ResolvedBoard[];
  /** Names that matched no board on any platform, so the caller can say so. */
  unresolved: string[];
  attempts: number;
}

/** Pause between probes, so resolving a list of names is not a burst. */
const PROBE_INTERVAL_MS = 300;

/**
 * Resolves company names to boards, trying each platform in turn.
 *
 * A name that resolves nowhere is reported rather than dropped: "we could not
 * find a board for that company" and "that company has no open roles" are
 * different answers, and only the second is about the company.
 */
export async function resolveBoards(
  companies: string[],
  sources: ProbeableSource[] = ["greenhouse", "lever", "ashby", "bamboohr", "zoho"],
): Promise<ResolveResult> {
  const boards: ResolvedBoard[] = [];
  const unresolved: string[] = [];
  let attempts = 0;

  for (const company of companies.map((c) => c.trim()).filter(Boolean)) {
    let found = false;
    outer: for (const token of tokenCandidates(company)) {
      for (const source of sources) {
        attempts++;
        if (attempts > 1) await sleep(PROBE_INTERVAL_MS);
        try {
          if (source === "zoho") {
            // Unlike the JSON probes this reads a whole HTML page, and the
            // `#jobs` blob sits at the very end of it — so no byte cap can help.
            // It stays affordable because Zoho answers an unknown subdomain with
            // a ~2.6KB catch-all page: only a portal that really exists costs the
            // full ~1.8MB, and finding one ends the search for this company.
            const url = `https://${encodeURIComponent(token)}.zohorecruit.com/jobs/Careers`;
            const page = await httpText(url, { timeoutMs: 10_000, retries: 0 });
            if (!page.ok || !isZohoCareersPortal(page.text)) continue;
            const postings = zohoPublishedJobs(parseZohoJobsList(page.text)).length;
            boards.push({ source: "zoho", token, company, postings });
            log.info("resolved board", { company, source, token, postings });
            found = true;
            break outer;
          }

          const response = await httpFetch(PROBES[source](token), { timeoutMs: 10_000, retries: 0 });
          if (!response.ok) continue;
          const payload = (await response.json()) as any;
          const listed = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.jobs)
              ? payload.jobs
              // BambooHR names the array "result".
              : Array.isArray(payload?.result)
                ? payload.result
                : [];
          const postings = listed.length;
          // An existing-but-empty board still resolves: the token is right, and
          // the company simply is not hiring today.
          boards.push({ source, token, company, postings });
          log.info("resolved board", { company, source, token, postings });
          found = true;
          break outer;
        } catch (error) {
          log.debug("board probe failed", { company, source, token, error: String(error) });
        }
      }
    }
    if (!found) unresolved.push(company);
  }

  return { boards, unresolved, attempts };
}
