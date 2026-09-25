import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { log } from "../log.js";
import { normalizeToken } from "./catalog.js";
import type { CatalogRow } from "./catalog.js";
import { boardFromUrl, companyFromToken, expandBoards } from "./expandBoards.js";
import type { BoardRef, BoardSource } from "./expandBoards.js";
import { httpFetch } from "./http.js";
import { list, rec, text } from "./json.js";
import { sleep } from "./pacer.js";

/** Common Crawl's static index files, served from a CDN rather than the often-overloaded query server. */
const COMMON_CRAWL_DATA = "https://data.commoncrawl.org/cc-index/collections";

/** The crawl list; the only request that touches index.commoncrawl.org. */
export const COMMON_CRAWL_COLLINFO = "https://index.commoncrawl.org/collinfo.json";

/** How a crawl is credited in source_dataset, and how a later run knows it has already been read. */
export function commonCrawlCredit(crawl: string): string {
  return `Common Crawl ${crawl} URL index`;
}

/** URL-index (SURT) prefixes for every ATS host with a board reader: host labels reversed, so "com,bamboohr," is every <company>.bamboohr.com. */
const COMMON_CRAWL_PREFIXES = [
  "io,greenhouse,boards)",
  "io,greenhouse,job-boards)",
  "co,lever,jobs)",
  "co,lever,eu,jobs)",
  "com,ashbyhq,jobs)",
  "com,workable,apply)",
  "com,smartrecruiters,jobs)",
  "com,rippling,ats)",
  "com,pinpointhq,",
  "com,teamtailor,",
  "com,recruitee,",
  "hr,breezy,",
  "com,jobvite,jobs)",
  "com,bamboohr,",
  "com,applytojob,",
  "com,myworkdayjobs,",
  "de,personio,jobs,",
  "com,personio,jobs,",
  "com,zohorecruit,",
  "in,zohorecruit,",
  "eu,zohorecruit,",
  "au,com,zohorecruit,",
  "io,gohire,jobs)",
  "com,jobscore,careers)",
  "com,trakstar,hire,",
  "com,paylocity,recruiting)",
  "com,isolvedhire,",
  "com,ultipro,recruiting)",
  "com,ultipro,recruiting2)",
  "com,applicantpro,",
  "com,join)/companies",
  "com,dayforcehcm,jobs)",
  "com,adp,workforcenow)",
  "com,adp,myjobs)",
] as const;

/** One gzip member of a cdx-NNNNN.gz shard, as cluster.idx locates it. */
interface IndexBlock {
  file: string;
  offset: number;
  length: number;
}

/** The newest crawl id in a collinfo.json payload. */
export function latestCrawl(collinfo: unknown): string | null {
  const ids = list(collinfo)
    .map((c) => text(rec(c).id))
    .filter((id) => /^CC-MAIN-\d{4}-\d{2}$/.test(id));
  return ids.sort().at(-1) ?? null;
}

/** The blocks of a sorted cluster.idx that can hold a prefix, including the one before its first key, which may begin mid-block. */
export function blocksForPrefix(clusterIndex: string[], prefix: string): IndexBlock[] {
  const keyOf = (line: string) => line.slice(0, line.indexOf(" "));
  let lo = 0;
  let hi = clusterIndex.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keyOf(clusterIndex[mid]!) < prefix) lo = mid + 1;
    else hi = mid;
  }
  const blocks: IndexBlock[] = [];
  for (let i = Math.max(0, lo - 1); i < clusterIndex.length; i++) {
    if (i >= lo && !keyOf(clusterIndex[i]!).startsWith(prefix)) break;
    const [, file, offset, length] = clusterIndex[i]!.split("\t");
    if (file && offset && length) blocks.push({ file, offset: Number(offset), length: Number(length) });
  }
  return blocks;
}

/** The URL a CDX line records, or "" when its JSON record is unreadable. */
function cdxUrl(line: string): string {
  try {
    return text(rec(JSON.parse(line.slice(line.indexOf("{")))).url);
  } catch {
    return "";
  }
}

/** Boards named by the CDX lines under a prefix, one per board, keyed case-insensitively as the catalog dedupes. */
export function boardsFromCdx(cdx: string, prefix: string, into = new Map<string, BoardRef>()): Map<string, BoardRef> {
  for (const line of cdx.split("\n")) {
    if (!line.startsWith(prefix)) continue;
    const url = cdxUrl(line);
    const ref = url ? boardFromUrl(url) : null;
    if (!ref) continue;
    const token = normalizeToken(ref.source, ref.token);
    const key = `${ref.source}:${token.toLowerCase()}`;
    if (!into.has(key)) into.set(key, { source: ref.source, token });
  }
  return into;
}

/** A readable stand-in for a slug token; an opaque one (UltiPro, Oracle, Paylocity, ADP) stays empty rather than guessed. */
export function fallbackBoardName(source: BoardSource, token: string): string {
  if (
    source === "ultipro" ||
    source === "oracle" ||
    source === "paylocity" ||
    source === "adp" ||
    source === "jobdiva"
  ) {
    return "";
  }
  if (source === "workday") return companyFromToken(token.split(".")[0] ?? "");
  if (source === "zoho") return companyFromToken(token.split(":")[0] ?? "");
  if (source === "teamtailor") return companyFromToken(token.replace(/^careers\./, ""));
  return companyFromToken(token);
}

/** A reader that fell back to the token, or to a tenant code inside it, has not stated a name. */
function derivedName(name: string, token: string): boolean {
  if (name === token || name === companyFromToken(token)) return true;
  if (token.split(/[/:.]/).some((part) => part && (name === part || name === companyFromToken(part)))) return true;
  return /^[A-Z0-9]{6,}$/.test(name) && /\d/.test(name);
}

interface Liveness {
  live: boolean;
  name?: string;
}

async function getJson(url: string, init: { method?: string; body?: string } = {}): Promise<unknown> {
  const response = await httpFetch(url, {
    ...init,
    timeoutMs: 20_000,
    retries: 1,
    headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
  });
  if (!response.ok) {
    // Tens of thousands of these are 404s, and an unread body holds its socket and buffer until collected.
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

const enc = encodeURIComponent;

/** One list request per board, never the per-posting detail pages some readers open, and the name the payload states where it has one. */
const PROBES: Partial<Record<BoardSource, (token: string) => Promise<Liveness>>> = {
  greenhouse: async (t) => {
    const board = rec(await getJson(`https://boards-api.greenhouse.io/v1/boards/${enc(t)}`));
    return "name" in board ? { live: true, name: text(board.name) } : { live: false };
  },
  // Lever hosts EU customers on a separate API, under the same token shape.
  lever: async (t) => {
    for (const api of ["api.lever.co", "api.eu.lever.co"]) {
      if (Array.isArray(await getJson(`https://${api}/v0/postings/${enc(t)}?mode=json`))) return { live: true };
    }
    return { live: false };
  },
  ashby: async (t) => ({
    live: Array.isArray(rec(await getJson(`https://api.ashbyhq.com/posting-api/job-board/${enc(t)}`)).jobs),
  }),
  workable: async (t) => {
    const account = rec(await getJson(`https://apply.workable.com/api/v1/widget/accounts/${enc(t)}`));
    return "name" in account ? { live: true, name: text(account.name) } : { live: false };
  },
  bamboohr: async (t) => ({
    live: Array.isArray(rec(await getJson(`https://${enc(t)}.bamboohr.com/careers/list`)).result),
  }),
  // SmartRecruiters answers any token with an empty list, so only postings prove the board is real.
  smartrecruiters: async (t) => {
    const page = rec(await getJson(`https://api.smartrecruiters.com/v1/companies/${enc(t)}/postings?limit=1`));
    const first = rec(list(page.content)[0]);
    return Number(page.totalFound ?? 0) > 0 ? { live: true, name: text(rec(first.company).name) } : { live: false };
  },
  rippling: async (t) => ({
    live: Array.isArray(await getJson(`https://api.rippling.com/platform/api/ats/v1/board/${enc(t)}/jobs`)),
  }),
  pinpoint: async (t) => ({
    live: Array.isArray(rec(await getJson(`https://${enc(t)}.pinpointhq.com/postings.json`)).data),
  }),
  recruitee: async (t) => {
    const offers = rec(await getJson(`https://${enc(t)}.recruitee.com/api/offers/`)).offers;
    return Array.isArray(offers) ? { live: true, name: text(rec(offers[0]).company_name) } : { live: false };
  },
  breezy: async (t) => {
    const jobs = await getJson(`https://${enc(t)}.breezy.hr/json`);
    return Array.isArray(jobs) ? { live: true, name: text(rec(rec(jobs[0]).company).name) } : { live: false };
  },
  workday: async (t) => {
    const [host = "", site = ""] = t.split("/");
    const tenant = host.split(".")[0] ?? "";
    const body = JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: "" });
    const page = rec(
      await getJson(`https://${host}.myworkdayjobs.com/wday/cxs/${enc(tenant)}/${enc(site)}/jobs`, {
        method: "POST",
        body,
      }),
    );
    return { live: typeof page.total === "number" };
  },
};

/** Every other platform goes through its own reader, asked for a week so date-paginated readers stop early. */
async function readerLiveness(ref: BoardRef): Promise<Liveness> {
  const result = await expandBoards({
    boards: [ref],
    freshness_hours: 24 * 7,
    limit: 10,
    include_undated: true,
    defer_salary: true,
    widen_roles: false,
  });
  const names = new Set(result.jobs.map((j) => j.company.trim()).filter(Boolean));
  // Only a name every returned posting agrees on is the board's own; on a multi-brand board the first may name a subsidiary.
  const only = names.size === 1 ? [...names][0]! : "";
  return { live: Boolean(result.meta.boards[0]?.reachable), name: only || undefined };
}

/** Whether a board answers, and the name it states about itself when it states one. */
export async function boardLiveness(ref: BoardRef): Promise<Liveness> {
  const probe = PROBES[ref.source];
  const found = probe ? await probe(ref.token) : await readerLiveness(ref);
  const name = found.name?.trim();
  return { live: found.live, name: name && !derivedName(name, ref.token) ? name : undefined };
}

interface LiveBoardsResult {
  rows: CatalogRow[];
  checked: number;
  /** Keys (source:token, lower-cased) of the boards checked and found not answering. */
  dead: string[];
  /** Boards the budget ran out before, which a later run should check again. */
  unchecked: number;
}

/** Checks boards round-robin across platforms, one request in flight and at least gapMs between starts per platform, so no ATS sees a burst. */
export async function liveBoards(
  boards: BoardRef[],
  opts: {
    budgetMs: number;
    /** At most this many checks are started, however much budget is left. */
    maxChecks?: number;
    workers?: number;
    gapMs?: number;
    check?: (ref: BoardRef) => Promise<Liveness>;
  },
): Promise<LiveBoardsResult> {
  const deadline = Date.now() + opts.budgetMs;
  const gapMs = opts.gapMs ?? 1_000;
  const check = opts.check ?? boardLiveness;
  const queues = new Map<string, BoardRef[]>();
  for (const board of boards) {
    const queue = queues.get(board.source) ?? [];
    queue.push(board);
    queues.set(board.source, queue);
  }
  const busy = new Set<string>();
  const lastStart = new Map<string, number>();
  const rows: CatalogRow[] = [];
  const dead: string[] = [];
  let checked = 0;
  let started = 0;

  const take = (): BoardRef | null => {
    const now = Date.now();
    let best: string | null = null;
    for (const [source, queue] of queues) {
      if (!queue.length || busy.has(source) || now - (lastStart.get(source) ?? 0) < gapMs) continue;
      if (best === null || (lastStart.get(source) ?? 0) < (lastStart.get(best) ?? 0)) best = source;
    }
    if (best === null || started >= (opts.maxChecks ?? Infinity)) return null;
    started++;
    busy.add(best);
    lastStart.set(best, now);
    return queues.get(best)!.shift()!;
  };
  const remaining = () => [...queues.values()].reduce((n, q) => n + q.length, 0);

  const worker = async () => {
    while (Date.now() < deadline) {
      const ref = take();
      if (!ref) {
        if (!remaining() || started >= (opts.maxChecks ?? Infinity)) return;
        await sleep(50);
        continue;
      }
      try {
        const found = await check(ref);
        checked++;
        if (found.live) {
          rows.push({
            source: ref.source,
            token: ref.token,
            name: found.name ?? fallbackBoardName(ref.source, ref.token),
            industry: "",
            country: "",
          });
        } else dead.push(`${ref.source}:${ref.token}`.toLowerCase());
      } catch (error) {
        // An unanswered board is not a dead one; it is left for a later run rather than counted either way.
        log.debug("common crawl liveness check failed", { board: `${ref.source}:${ref.token}`, error: String(error) });
      } finally {
        busy.delete(ref.source);
      }
    }
  };
  await Promise.all(Array.from({ length: opts.workers ?? 6 }, worker));
  return { rows, checked, dead, unchecked: boards.length - checked };
}

/** How far a crawl too large for one run has got: the boards already checked and found not answering, so the next run starts past them. */
interface CrawlProgress {
  crawl: string;
  not_answering: string[];
}

function readProgress(path: string, crawl: string): Set<string> {
  try {
    const progress = rec(JSON.parse(readFileSync(path, "utf8")));
    return text(progress.crawl) === crawl ? new Set(list(progress.not_answering).map(text).filter(Boolean)) : new Set();
  } catch {
    // No file is the normal case: the crawl is new, or it finished last time.
    return new Set();
  }
}

/** The crawl to read: an unfinished checkpoint first, oldest first, so a newer crawl never strands one; otherwise the one asked for, or the newest. */
export async function crawlToRead(opts: {
  asked: string;
  progressDir: string;
  /** The catalog's source_dataset, which credits every finished crawl. */
  recorded: string;
  newest: () => Promise<string | null>;
}): Promise<string | null> {
  if (opts.asked !== "latest") return opts.asked;
  let files: string[] = [];
  try {
    files = readdirSync(opts.progressDir);
  } catch {
    // No directory means no crawl has ever been left unfinished.
  }
  const unfinished = files
    .map((file) => /^(CC-MAIN-\d{4}-\d{2})\.json$/.exec(file)?.[1])
    .filter((crawl): crawl is string => Boolean(crawl) && !opts.recorded.includes(commonCrawlCredit(crawl!)))
    .sort();
  return unfinished[0] ?? opts.newest();
}

interface AdvanceCrawlResult {
  /** Live boards to add. */
  rows: CatalogRow[];
  /** Boards the crawl names that the catalog lacks and no earlier run found not answering. */
  candidates: number;
  /** Boards found not answering by this run. */
  dead: number;
  unchecked: number;
  /** Every board the crawl names has now been checked, so the crawl can be credited and its progress file is gone. */
  finished: boolean;
}

/** Checks a crawl's uncatalogued boards, resuming after those earlier runs found not answering, and keeps that record until the crawl is finished. */
export async function advanceCrawl(opts: {
  crawl: string;
  found: Map<string, BoardRef>;
  /** Keys (source:token, lower-cased) already in the catalog or another import. */
  known: ReadonlySet<string>;
  progressDir: string;
  budgetMs: number;
  maxChecks?: number;
  gapMs?: number;
  check?: (ref: BoardRef) => Promise<Liveness>;
}): Promise<AdvanceCrawlResult> {
  const path = join(opts.progressDir, `${opts.crawl}.json`);
  const notAnswering = readProgress(path, opts.crawl);
  const candidates = [...opts.found.entries()]
    .filter(([key]) => !opts.known.has(key) && !notAnswering.has(key))
    .map(([, ref]) => ref);
  const result = await liveBoards(candidates, {
    budgetMs: opts.budgetMs,
    maxChecks: opts.maxChecks,
    gapMs: opts.gapMs,
    check: opts.check,
  });
  const finished = result.unchecked === 0;
  if (finished) {
    rmSync(path, { force: true });
  } else {
    for (const key of result.dead) notAnswering.add(key);
    const progress: CrawlProgress = { crawl: opts.crawl, not_answering: [...notAnswering].sort() };
    mkdirSync(opts.progressDir, { recursive: true });
    // One key per line, so a refresh pull request's diff shows exactly which boards were ruled out.
    writeFileSync(path, JSON.stringify(progress, null, 2) + "\n");
  }
  return {
    rows: result.rows,
    candidates: candidates.length,
    dead: result.dead.length,
    unchecked: result.unchecked,
    finished,
  };
}

/** Reads one crawl's URL index for every ATS prefix: cluster.idx once, then only the byte ranges that can hold those hosts. */
export async function commonCrawlBoards(
  crawl: string,
  opts: { fetchImpl?: typeof fetch; gapMs?: number } = {},
): Promise<Map<string, BoardRef>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const indexUrl = `${COMMON_CRAWL_DATA}/${crawl}/indexes/cluster.idx`;
  const response = await fetchImpl(indexUrl);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${indexUrl}`);
  const clusterIndex = (await response.text()).split("\n").filter(Boolean);
  const boards = new Map<string, BoardRef>();
  for (const prefix of COMMON_CRAWL_PREFIXES) {
    for (const block of blocksForPrefix(clusterIndex, prefix)) {
      const url = `${COMMON_CRAWL_DATA}/${crawl}/indexes/${block.file}`;
      const range = await fetchImpl(url, {
        headers: { range: `bytes=${block.offset}-${block.offset + block.length - 1}` },
      });
      if (range.status !== 206) throw new Error(`HTTP ${range.status} for a range of ${url}`);
      boardsFromCdx(gunzipSync(Buffer.from(await range.arrayBuffer())).toString("utf8"), prefix, boards);
      // Sequential reads with a short gap keep this a light, steady load on a public CDN.
      await sleep(opts.gapMs ?? 300);
    }
  }
  return boards;
}
