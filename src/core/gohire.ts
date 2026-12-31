import { titleMatches } from "./expandBoards.js";

/** GoHire's one list of every job it hosts, as plain URLs; 1.4 MB for about 17,600 jobs at 5,000 companies in December 2026. */
export const GOHIRE_SITEMAP = "https://jobs.gohire.io/sitemap.txt";

/** The company part of a board's address ("the-27th-parallel" of "the-27th-parallel-fivs9w8z"), or null for a bare code that names no company. */
export function goHireCompanySlug(token: string): string | null {
  const at = token.lastIndexOf("-");
  return at > 0 ? token.slice(0, at).toLowerCase() : null;
}

/** Each company's job titles from the sitemap, keyed by the company part of its address; the sitemap writes a company number where boards write a code, so only the name part is shared. */
export function parseGoHireSitemap(text: string): Map<string, string[]> {
  const titles = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    const match = /^https?:\/\/jobs\.gohire\.io\/([a-z0-9-]+)-\d+\/([a-z0-9-]+)-\d+\/?\s*$/i.exec(line.trim());
    if (!match) continue;
    const company = match[1]!.toLowerCase();
    const list = titles.get(company) ?? [];
    list.push(match[2]!.replace(/-/g, " ").trim().toLowerCase());
    titles.set(company, list);
  }
  return titles;
}

/** The code a board's address ends in, which is the board's identity in either form. */
function goHireCode(token: string): string {
  return token.slice(token.lastIndexOf("-") + 1).toLowerCase();
}

/** A company name written as GoHire writes it in an address: "A & B Tool Rentals Ltd" is "a-and-b-tool-rentals-ltd". */
export function goHireNameSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** GoHire boards the sitemap shows hold no job of these titles, as source:token keys; a board it cannot place is never skipped. */
export function goHireBoardsToSkip(
  boards: ReadonlyArray<{ source: string; token: string; name?: string }>,
  sitemap: ReadonlyMap<string, string[]>,
  roles: string[],
  everyBoard: ReadonlyArray<{ source: string; token: string; name?: string }> = boards,
): Set<string> {
  const skip = new Set<string>();
  if (!roles.length) return skip;
  // A board stored by code is placed by its name, which only names the company when it is not the code itself and no board anywhere in the list shares it; counting only a filtered slice made a shared name look unique.
  const byName = (board: { token: string; name?: string }) =>
    board.name && board.name.toLowerCase() !== board.token.toLowerCase() ? goHireNameSlug(board.name) : "";
  const named = new Map<string, Set<string>>();
  const claim = (slug: string, token: string) => {
    if (slug) named.set(slug, (named.get(slug) ?? new Set()).add(goHireCode(token)));
  };
  for (const board of everyBoard) {
    if (board.source !== "gohire") continue;
    claim(goHireCompanySlug(board.token) ?? "", board.token);
    claim(byName(board), board.token);
  }
  for (const board of boards) {
    if (board.source !== "gohire") continue;
    const fromName = byName(board);
    const company = goHireCompanySlug(board.token) ?? (fromName && named.get(fromName)?.size === 1 ? fromName : null);
    const titles = company ? sitemap.get(company) : undefined;
    // The board reader matches the same slug-made titles, so a miss here is a miss there.
    if (titles && !titles.some((title) => titleMatches(title, roles))) skip.add(`${board.source}:${board.token}`);
  }
  return skip;
}

/** What asking a code ended in: its address, a definite no (404, or no redirect to an address), or a temporary failure (timeout, network, 5xx). */
export type GoHireOutcome = "resolved" | "not_found" | "no_address" | "transient";

/** One code's history across refresh runs: the address once learned, or when a failed code may be asked again. */
interface GoHireCodeProgress {
  outcome: GoHireOutcome;
  tries: number;
  last_tried: string;
  retry_after?: string;
  address?: string;
}

/** Every code a refresh has asked about, kept between runs so each run spends its budget on codes not yet tried. */
export interface GoHireProgress {
  version: 1;
  codes: Record<string, GoHireCodeProgress>;
}

export function emptyGoHireProgress(): GoHireProgress {
  return { version: 1, codes: {} };
}

/** Reads saved progress, keeping only well-formed entries; anything else starts empty. */
export function goHireProgressFrom(value: unknown): GoHireProgress {
  const progress = emptyGoHireProgress();
  const codes = (value as { codes?: unknown } | null)?.codes;
  if (!codes || typeof codes !== "object") return progress;
  for (const [code, entry] of Object.entries(codes as Record<string, Partial<GoHireCodeProgress>>)) {
    if (!entry || typeof entry !== "object" || typeof entry.outcome !== "string") continue;
    progress.codes[code] = {
      outcome: entry.outcome,
      tries: Number(entry.tries) || 1,
      last_tried: String(entry.last_tried ?? ""),
      ...(entry.retry_after ? { retry_after: String(entry.retry_after) } : {}),
      ...(entry.address ? { address: String(entry.address) } : {}),
    };
  }
  return progress;
}

const DAY_MS = 86_400_000;

/** When a failed code may be asked again: doubling from a week after a temporary failure, capped at eight weeks, and from four weeks after a definite one, capped at twenty-four. */
export function goHireRetryAfter(outcome: Exclude<GoHireOutcome, "resolved">, tries: number, now: number): string {
  const [base, cap] = outcome === "transient" ? [7, 56] : [28, 168];
  const days = Math.min(cap, base * 2 ** Math.max(0, tries - 1));
  return new Date(now + days * DAY_MS).toISOString();
}

/** Bare codes in the order a run asks them: never tried first, in stored order, then failures whose retry date has passed, longest waiting first. */
function goHireQueue(tokens: string[], progress: GoHireProgress, now: number): string[] {
  const fresh: string[] = [];
  const due: string[] = [];
  for (const token of new Set(tokens)) {
    if (goHireCompanySlug(token)) continue;
    const seen = progress.codes[token];
    if (!seen) fresh.push(token);
    else if (seen.outcome !== "resolved" && Date.parse(seen.retry_after ?? "") <= now) due.push(token);
  }
  due.sort((a, b) => Date.parse(progress.codes[a]!.last_tried) - Date.parse(progress.codes[b]!.last_tried));
  return [...fresh, ...due];
}

export interface ReaddressResult {
  /** Codes whose address this run learned. */
  addresses: Map<string, string>;
  asked: number;
  /** Of those, codes asked for the first time. */
  unique: number;
  /** Of those, codes asked again after an earlier failure. */
  retried: number;
  outcomes: Record<Exclude<GoHireOutcome, "resolved">, number>;
  /** Bare codes still without an address after this run, and how many of them a run could ask now. */
  backlog: { unresolved: number; due: number };
  stoppedBy?: "rate-limited" | "budget";
}

/** A coded board's final address, as the refresh learns it: one request each, without following the redirect, paced, stopping at the first refusal, and recording every answer in `progress` so the next run starts where this one stopped. */
export async function readdressGoHire(
  tokens: string[],
  opts: {
    fetch?: typeof fetch;
    pauseMs?: number;
    budgetMs: number;
    now?: () => number;
    progress?: GoHireProgress;
  },
): Promise<ReaddressResult> {
  const get = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const progress = opts.progress ?? emptyGoHireProgress();
  const ends = now() + opts.budgetMs;
  const addresses = new Map<string, string>();
  const outcomes = { not_found: 0, no_address: 0, transient: 0 };
  let asked = 0;
  let unique = 0;
  let retried = 0;
  let stoppedBy: ReaddressResult["stoppedBy"];
  const record = (token: string, outcome: GoHireOutcome, address?: string) => {
    const at = now();
    const tries = (progress.codes[token]?.tries ?? 0) + 1;
    if (outcome === "resolved") {
      progress.codes[token] = { outcome, tries, last_tried: new Date(at).toISOString(), address };
      addresses.set(token, address!);
      return;
    }
    outcomes[outcome]++;
    progress.codes[token] = {
      outcome,
      tries,
      last_tried: new Date(at).toISOString(),
      retry_after: goHireRetryAfter(outcome, tries, at),
    };
  };
  for (const token of goHireQueue(tokens, progress, now())) {
    if (now() >= ends) {
      stoppedBy = "budget";
      break;
    }
    if (asked && opts.pauseMs) await new Promise((resolve) => setTimeout(resolve, opts.pauseMs));
    asked++;
    const counted = () => (progress.codes[token] ? retried++ : unique++);
    let response: Response;
    try {
      response = await get(`https://jobs.gohire.io/${encodeURIComponent(token)}`, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      counted();
      record(token, "transient");
      continue;
    }
    // A refusal says nothing about this code, so it is asked first next time rather than backed off.
    if (response.status === 429) {
      stoppedBy = "rate-limited";
      break;
    }
    counted();
    const location = response.headers.get("location") ?? "";
    const slug = /^https:\/\/jobs\.gohire\.io\/([a-z0-9-]+)\/?$/i.exec(location)?.[1]?.toLowerCase();
    if (slug && slug.endsWith(`-${token.toLowerCase()}`)) record(token, "resolved", slug);
    else if (response.status >= 500) record(token, "transient");
    else if (response.status === 404 || response.status === 410) record(token, "not_found");
    else record(token, "no_address");
  }
  const bare = [...new Set(tokens)].filter((token) => !goHireCompanySlug(token));
  const unresolved = bare.filter((token) => progress.codes[token]?.outcome !== "resolved");
  return {
    addresses,
    asked,
    unique,
    retried,
    outcomes,
    backlog: { unresolved: unresolved.length, due: goHireQueue(unresolved, progress, now()).length },
    ...(stoppedBy ? { stoppedBy } : {}),
  };
}

/** Addresses learned in any run for codes the list still holds bare, so a run before the last refresh merged applies them again without asking. */
export function learnedGoHireAddresses(tokens: string[], progress: GoHireProgress): Map<string, string> {
  const found = new Map<string, string>();
  for (const token of tokens) {
    const entry = progress.codes[token];
    if (!goHireCompanySlug(token) && entry?.outcome === "resolved" && entry.address) found.set(token, entry.address);
  }
  return found;
}

/** Drops codes the list no longer holds bare: an address now stored on main, or a board gone from the list. */
export function pruneGoHireProgress(progress: GoHireProgress, tokens: string[]): number {
  const bare = new Set(tokens.filter((token) => !goHireCompanySlug(token)));
  let dropped = 0;
  for (const code of Object.keys(progress.codes)) {
    if (bare.has(code)) continue;
    delete progress.codes[code];
    dropped++;
  }
  return dropped;
}

/** GoHire rows as the list should hold them: one per board under its full address, which reads in one request, named without the code that ends the address. */
export function tidyGoHireRows<
  T extends { source: string; token: string; name: string; industry: string; country: string },
>(rows: readonly T[]): T[] {
  const codeOf = goHireCode;
  const withoutCode = (name: string, code: string) =>
    name.replace(new RegExp(`\\s+${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim() || name;
  const byCode = new Map<string, T[]>();
  for (const row of rows) {
    if (row.source !== "gohire") continue;
    const list = byCode.get(codeOf(row.token)) ?? [];
    list.push(row);
    byCode.set(codeOf(row.token), list);
  }
  const replaced = new Map<T, T | null>();
  for (const [code, group] of byCode) {
    const address = group.find((row) => goHireCompanySlug(row.token)) ?? group[0]!;
    // A name the code row was given by a registry beats one made from the address; a name that is only the code is no name.
    const named = group.find((row) => !goHireCompanySlug(row.token) && row.name && row.name.toLowerCase() !== code);
    const kept = {
      ...address,
      name: named?.name ?? withoutCode(address.name, code),
      industry: address.industry || group.find((row) => row.industry)?.industry || "",
      country: address.country || group.find((row) => row.country)?.country || "",
    };
    for (const row of group) replaced.set(row, row === address ? kept : null);
  }
  return rows.flatMap((row) => {
    if (!replaced.has(row)) return [row];
    const next = replaced.get(row);
    return next ? [next] : [];
  });
}
