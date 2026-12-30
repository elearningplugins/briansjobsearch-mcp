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

/** A coded board's final address, as the refresh learns it: one request each, without following the redirect, paced, and stopping at the first refusal. */
export async function readdressGoHire(
  tokens: string[],
  opts: { fetch?: typeof fetch; pauseMs?: number; budgetMs: number; now?: () => number },
): Promise<{ addresses: Map<string, string>; asked: number; stoppedBy?: "rate-limited" | "budget" }> {
  const get = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const ends = now() + opts.budgetMs;
  const addresses = new Map<string, string>();
  let asked = 0;
  for (const token of tokens) {
    if (goHireCompanySlug(token)) continue;
    if (now() >= ends) return { addresses, asked, stoppedBy: "budget" };
    if (asked && opts.pauseMs) await new Promise((resolve) => setTimeout(resolve, opts.pauseMs));
    asked++;
    let response: Response;
    try {
      response = await get(`https://jobs.gohire.io/${encodeURIComponent(token)}`, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      continue;
    }
    if (response.status === 429) return { addresses, asked, stoppedBy: "rate-limited" };
    const location = response.headers.get("location") ?? "";
    const slug = /^https:\/\/jobs\.gohire\.io\/([a-z0-9-]+)\/?$/i.exec(location)?.[1]?.toLowerCase();
    if (slug && slug.endsWith(`-${token.toLowerCase()}`)) addresses.set(token, slug);
  }
  return { addresses, asked };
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
