import { httpText } from "./http.js";
import { isZohoCareersPortal } from "./zoho.js";
import { boardFromUrl } from "./expandBoards.js";
import { recordLearnedBoards } from "./learnedBoards.js";
import { SOURCES } from "./sources.js";
import { assertPublicHttpUrl } from "./safeUrl.js";
import { log } from "../log.js";
import type { BoardRef } from "./expandBoards.js";

/**
 * Finds which ATS a company uses by reading the company's own website.
 *
 * The enumeration problem stated properly: nobody publishes an index of board
 * tokens, but company *domains* are everywhere and cheap. A company's site
 * almost always links to wherever it takes applications, so one or two requests
 * turn a domain into a board — and that is the same signal the technology-
 * profiling datasets are built from, run live instead of inherited months
 * stale.
 *
 * It reaches boards nothing else does. Token guessing from a name only works
 * when the token *is* the name; it will never find Second Nature's BambooHR
 * board at `gvi`, a Paylocity UUID, or a Workday `tenant.wdN/site`. A careers
 * link states all three outright.
 *
 * Bounded on purpose: a handful of pages and, only if the markup gave nothing
 * away, a handful of same-origin scripts. That is a lookup, not a crawl. It
 * stores no posting — what it learns is a board, which is the line everything
 * else here holds too.
 */

/** Pages read per scan: the homepage plus a few careers-looking links. */
export const MAX_SCAN_PAGES = 5;
/** Script bundles read, and only when the markup revealed nothing. */
export const MAX_SCAN_SCRIPTS = 4;
/** A bundle can be megabytes; there is no point reading all of it twice over. */
const MAX_BODY_BYTES = 4_000_000;

/**
 * Hosts that identify an ATS, taken from the source registry so this cannot
 * drift from the platforms expand_boards actually supports.
 */
const ATS_DOMAINS = [...new Set(SOURCES.flatMap((s) => s.domains.map((d) => d.split("/")[0]!)))]
  .filter(Boolean)
  .sort((a, b) => b.length - a.length);

const ATS_PATTERN = new RegExp(
  String.raw`(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*(?:${ATS_DOMAINS.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:\/[^\s"'<>)\\]*)?`,
  "gi",
);

/**
 * Every board named anywhere in a blob of text.
 *
 * Deliberately not an HTML parse: the reference is as likely to be a string
 * inside a JavaScript bundle as an href. Each candidate is handed to
 * `boardFromUrl`, so what counts as a board is exactly what expand_boards can
 * read — a vendor's own marketing host names no company and is dropped there.
 */
export function boardsIn(text: string): BoardRef[] {
  const seen = new Set<string>();
  const out: BoardRef[] = [];
  for (const match of text.matchAll(ATS_PATTERN)) {
    const raw = match[0];
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const ref = boardFromUrl(url);
    if (!ref) continue;
    const key = `${ref.source}:${ref.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/** Same-origin links that look like they lead to a careers page. */
export function careersLinksIn(html: string, origin: string): string[] {
  const base = new URL(origin);
  const out = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)) {
    const href = match[1]!;
    const label = match[2]!.replace(/<[^>]*>/g, " ");
    if (/^(javascript|mailto|tel):/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    // Offsite is someone else's website; following it would be a crawl.
    if (url.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (!/career|job|join|hiring|vacanc|opening|work-with|we-are-hiring/i.test(`${url.pathname} ${label}`)) continue;
    url.hash = "";
    out.add(url.toString());
  }
  return [...out];
}

/** Same-origin script bundles, in document order. */
export function scriptUrlsIn(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  const out = new Set<string>();
  for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    let url: URL;
    try {
      url = new URL(match[1]!, base);
    } catch {
      continue;
    }
    if (url.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    out.add(url.toString());
  }
  return [...out];
}

/**
 * A career site an ATS serves on the company's own domain.
 *
 * Zoho Recruit lets a customer map a career site onto a host of their own, so
 * `careers.facctum.com` and `jobs.axelites.com` are Zoho portals that say
 * nothing about it in their hostnames — a survey of Zoho-using sites came back
 * mostly such domains. Nothing that reads URLs can see them, but the page
 * itself is unmistakable: served from Zoho's own bundles, carrying Zoho's jobs
 * blob, and answering `/jobs/Careers` with the same payload a
 * `*.zohorecruit.*` board does.
 *
 * Both signals are required. `static.zohocdn.com/recruit/` alone could be any
 * page embedding a widget, and a `jobs` element alone is every careers page
 * ever written; together they are a Zoho career site.
 *
 * The underlying tenant wins where the page names it, because one board reached
 * by two hosts would otherwise return the same postings twice.
 */
export function whiteLabelBoardIn(html: string, pageUrl: string): BoardRef | null {
  const servedByZoho = /static\.zohocdn\.com\/recruit\//.test(html);
  if (!servedByZoho || !isZohoCareersPortal(html)) return null;

  const named = boardsIn(html).find((b) => b.source === "zoho");
  if (named) return named;

  try {
    return { source: "zoho", token: new URL(pageUrl).hostname.toLowerCase() };
  } catch {
    return null;
  }
}

/** Accepts a domain however it is written, and refuses anything that is not one. */
export function normalizeSite(input: string): string | null {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  // A hostname, not a word someone typed.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  return `https://${host}/`;
}

export interface SiteScanDeps {
  fetch?: (url: string) => Promise<{ ok: boolean; status: number; text: string }>;
  record?: (boards: Array<{ source: string; token: string; name: string }>) => void;
}

export interface SiteScanResult {
  site: string;
  boards: BoardRef[];
  warnings: string[];
  meta: { pages_read: number; scripts_read: number; elapsed_ms: number };
}

export async function scanSite(input: string, deps: SiteScanDeps = {}): Promise<SiteScanResult> {
  const started = Date.now();
  const site = normalizeSite(input);
  const warnings: string[] = [];
  if (!site) {
    return {
      site: input,
      boards: [],
      warnings: [`"${input}" is not a domain.`],
      meta: { pages_read: 0, scripts_read: 0, elapsed_ms: 0 },
    };
  }

  if (!deps.fetch) {
    try {
      await assertPublicHttpUrl(site);
    } catch (error) {
      return {
        site: input,
        boards: [],
        warnings: [String(error)],
        meta: { pages_read: 0, scripts_read: 0, elapsed_ms: Date.now() - started },
      };
    }
  }

  const fetchPage =
    deps.fetch ??
    (async (url: string) => {
      const res = await httpText(url, { timeoutMs: 20_000, retries: 1, publicOnly: true });
      // A bundle can be several megabytes and the board reference, when there
      // is one, is a hostname — scanning the whole thing buys nothing.
      return { ok: res.ok, status: res.status, text: res.text.slice(0, MAX_BODY_BYTES) };
    });
  const record = deps.record ?? ((boards) => recordLearnedBoards(boards));

  const boards: BoardRef[] = [];
  const seen = new Set<string>();
  const add = (found: BoardRef[]) => {
    for (const ref of found) {
      const key = `${ref.source}:${ref.token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      boards.push(ref);
    }
  };

  let pages = 0;
  let scripts = 0;
  const queue = [site];
  const visited = new Set<string>();
  const scriptCandidates: string[] = [];

  while (queue.length && pages < MAX_SCAN_PAGES && !boards.length) {
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    visited.add(url);

    let page: { ok: boolean; status: number; text: string };
    try {
      page = await fetchPage(url);
    } catch (error) {
      warnings.push(`Could not read ${url}: ${String(error)}`);
      continue;
    }
    if (!page.ok) {
      warnings.push(`${url} answered ${page.status}.`);
      continue;
    }
    pages++;

    add(boardsIn(page.text));
    // Only when nothing named a board outright: a page that states its board is
    // always the better answer than one inferred from how it is served.
    if (!boards.length) {
      const whiteLabel = whiteLabelBoardIn(page.text, url);
      if (whiteLabel) add([whiteLabel]);
    }
    if (boards.length) break;

    // Only the first page's careers links are followed: two hops from a
    // homepage is a lookup, three is a crawl.
    if (url === site) {
      queue.push(...careersLinksIn(page.text, site));
      scriptCandidates.push(...scriptUrlsIn(page.text, url));
    } else {
      scriptCandidates.push(...scriptUrlsIn(page.text, url));
    }
  }

  // Only now, and only if the markup gave nothing away. A single-page app
  // renders its careers link from JavaScript, so the board can be a string in a
  // megabyte bundle and nowhere else — which is exactly how numentica.com hides
  // numentica.zohorecruit.com.
  if (!boards.length) {
    for (const url of scriptCandidates.slice(0, MAX_SCAN_SCRIPTS)) {
      try {
        const script = await fetchPage(url);
        if (!script.ok) continue;
        scripts++;
        add(boardsIn(script.text));
        if (boards.length) break;
      } catch (error) {
        log.debug("script fetch failed", { url, error: String(error) });
      }
    }
  }

  if (boards.length) {
    // A board found this way is one nothing else could name. Remember it.
    record(boards.map((b) => ({ ...b, name: new URL(site).hostname })));
  } else if (pages) {
    warnings.push(
      `Read ${pages} page(s) and ${scripts} script(s) of ${site} and found no ATS board. ` +
        "The company may take applications by email, use a platform this tool cannot expand, or hide the link behind a form.",
    );
  } else {
    warnings.push(`Could not read ${site}.`);
  }

  const elapsed = Date.now() - started;
  log.info("site scan", { site, boards: boards.length, pages, scripts, elapsed_ms: elapsed });
  return { site, boards, warnings, meta: { pages_read: pages, scripts_read: scripts, elapsed_ms: elapsed } };
}
