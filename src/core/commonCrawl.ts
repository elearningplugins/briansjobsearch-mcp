import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { log } from "../log.js";
import { boardKey, normalizeToken } from "./catalog.js";
import type { CatalogRow } from "./catalog.js";
import { BOARD_SOURCES, boardFromUrl, companyFromToken, expandBoards } from "./expandBoards.js";
import type { BoardRef, BoardSource } from "./expandBoards.js";
import { BlockedError, httpFetch, RateLimitedError, TransientError, withResponseLog } from "./http.js";
import { isExcludedBoard } from "./sources.js";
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

/** Every crawl id in a collinfo.json payload, oldest first. */
export function crawlIds(collinfo: unknown): string[] {
  return list(collinfo)
    .map((c) => text(rec(c).id))
    .filter((id) => /^CC-MAIN-\d{4}-\d{2}$/.test(id))
    .sort();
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

/** A board on a platform whose reader cannot parse what it sent: not dead, and not worth asking again until the reader changes. */
class UnsupportedBoardError extends Error {
  constructor(ref: BoardRef) {
    super(`${ref.source}:${ref.token} answered in a format the reader cannot parse`);
    this.name = "UnsupportedBoardError";
  }
}

async function getJson(url: string, init: { method?: string; body?: string } = {}): Promise<unknown> {
  const response = await httpFetch(url, {
    ...init,
    timeoutMs: 20_000,
    retries: 1,
    headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
  });
  // A refusal says this runner was turned away, not that the board is gone, so it is retried rather than recorded as not answering.
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    throw new BlockedError(url, response.status);
  }
  if (!response.ok) {
    // Tens of thousands of these are 404s, and an unread body holds its socket and buffer until collected.
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    // A 200 that is not JSON is a maintenance page or a broken read, which says nothing about whether the board exists.
    throw new TransientError(url, response.status);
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
  let unsettled: string | undefined;
  const { result, statuses } = await withResponseLog(() =>
    expandBoards({
      onUnsettled: (_board, why) => {
        unsettled = why;
      },
      boards: [ref],
      freshness_hours: 24 * 7,
      limit: 10,
      include_undated: true,
      defer_salary: true,
      widen_roles: false,
    }),
  );
  const names = new Set(result.jobs.map((j) => j.company.trim()).filter(Boolean));
  // Only a name every returned posting agrees on is the board's own; on a multi-brand board the first may name a subsidiary.
  const only = names.size === 1 ? [...names][0]! : "";
  const live = Boolean(result.meta.boards[0]?.reachable);
  // A board the reader could not parse is a gap in the reader; one it did not get to look at says nothing yet. Neither is a board that is not there.
  if (!live && unsettled === "unparseable") throw new UnsupportedBoardError(ref);
  if (!live && unsettled) throw new Error(`${ref.source}:${ref.token} was not read (${unsettled})`);
  // Many readers turn any non-200 into "no board", so what the host actually answered decides: a refusal or a failure is asked again, and only a clean answer counts as not there.
  if (!live && statuses.some((s) => s === 401 || s === 403 || s === 429))
    throw new BlockedError(`${ref.source}:${ref.token}`, 403);
  if (!live && statuses.some((s) => s === 0 || s >= 500))
    throw new Error(`${ref.source}:${ref.token} was not read (failed)`);
  return { live, name: only || undefined };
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
  /** Boards not settled this run, which a later run should check again: never reached, or asked and not answered. */
  unchecked: number;
  /** Keys of boards that were asked but not answered (throttled, refused, a failing server or network), to try again later. */
  deferred: string[];
  /** Keys of boards whose reader could not parse them. */
  unsupported: string[];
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
  const deferred: string[] = [];
  const unsupported: string[] = [];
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
        const key = `${ref.source}:${ref.token}`.toLowerCase();
        if (error instanceof UnsupportedBoardError) unsupported.push(key);
        else deferred.push(key);
        // A throttled platform is left alone for the rest of the run: its other boards stay untried for a later one, rather than each failing at once and counting toward being given up.
        if (error instanceof RateLimitedError) queues.delete(ref.source);
        log.debug("common crawl liveness check failed", { board: `${ref.source}:${ref.token}`, error: String(error) });
      } finally {
        busy.delete(ref.source);
      }
    }
  };
  await Promise.all(Array.from({ length: opts.workers ?? 6 }, worker));
  return {
    rows,
    checked,
    dead,
    unchecked: boards.length - checked,
    deferred,
    unsupported,
  };
}

/** A board found live in an unfinished or uncredited crawl, kept so a later run adds it again without asking. */
interface LiveRow {
  source: BoardSource;
  token: string;
  name: string;
}

/** How far a crawl has got across runs: what was ruled out, what to try again, what was found, and whether every board is settled. */
interface CrawlProgress {
  crawl: string;
  not_answering: string[];
  unsupported?: string[];
  /** Boards asked but not answered, with how many runs that has happened in. */
  deferred?: Record<string, number>;
  /** Boards that went unanswered in MAX_DEFERRALS runs, set aside so one blocked host cannot hold a crawl open forever. */
  gave_up?: string[];
  live?: LiveRow[];
  finished?: boolean;
}

/** Runs a board may go unanswered in before the crawl stops waiting for it. */
export const MAX_DEFERRALS = 3;

function readProgress(path: string, crawl: string): CrawlProgress {
  const empty: CrawlProgress = { crawl, not_answering: [] };
  try {
    const raw = rec(JSON.parse(readFileSync(path, "utf8")));
    if (text(raw.crawl) !== crawl) return empty;
    const keys = (value: unknown) => list(value).map(text).filter(Boolean);
    const deferred: Record<string, number> = {};
    for (const [key, count] of Object.entries(rec(raw.deferred))) if (Number(count) > 0) deferred[key] = Number(count);
    return {
      crawl,
      not_answering: keys(raw.not_answering),
      unsupported: keys(raw.unsupported),
      deferred,
      gave_up: keys(raw.gave_up),
      live: list(raw.live)
        .map(rec)
        .filter((row) => text(row.source) && text(row.token))
        .map((row) => ({ source: text(row.source) as BoardSource, token: text(row.token), name: text(row.name) })),
      finished: raw.finished === true,
    };
  } catch {
    // No file is the normal case: the crawl is new, or it finished last time.
    return empty;
  }
}

/** Saved progress for a crawl, from the state directory, else seeded from the checkpoint an older refresh kept in the repository. */
function loadProgress(crawl: string, progressDir: string, legacyDir?: string): CrawlProgress {
  const path = join(progressDir, `${crawl}.json`);
  if (existsSync(path) || !legacyDir) return readProgress(path, crawl);
  return readProgress(join(legacyDir, `${crawl}.json`), crawl);
}

/** Crawls with a progress file in a directory. */
function crawlsWithProgress(dir: string | undefined): string[] {
  if (!dir) return [];
  try {
    return readdirSync(dir)
      .map((file) => /^(CC-MAIN-\d{4}-\d{2})\.json$/.exec(file)?.[1])
      .filter((crawl): crawl is string => Boolean(crawl));
  } catch {
    // No directory means no crawl has ever been left unfinished.
    return [];
  }
}

/** How many of the newest crawls a run looks back over for one not yet credited, about a year at Common Crawl's pace. */
const CRAWL_LOOKBACK = 12;

/**
 * The crawl to read. A crawl named outright is read as asked. Otherwise an unfinished one comes first, oldest first, so a newer crawl never strands it; then the oldest crawl not yet credited, among the newest CRAWL_LOOKBACK and no older than `since` (default: the oldest crawl already credited), so a release published between runs is not skipped. With nothing credited yet, the newest. Null when every crawl in range is credited.
 */
export async function crawlToRead(opts: {
  asked: string;
  progressDir: string;
  /** Where an older refresh kept progress in the repository, read as well until that crawl is finished. */
  legacyDir?: string;
  /** The catalog's source_dataset, which credits every finished crawl. */
  recorded: string;
  /** Every crawl id the index lists. */
  crawls: () => Promise<string[]>;
  since?: string;
  lookback?: number;
}): Promise<string | null> {
  if (opts.asked !== "latest") return opts.asked;
  const credited = (crawl: string) => opts.recorded.includes(commonCrawlCredit(crawl));
  const unfinished = [...new Set([...crawlsWithProgress(opts.progressDir), ...crawlsWithProgress(opts.legacyDir)])]
    .filter((crawl) => !credited(crawl))
    .sort();
  if (unfinished[0]) return unfinished[0];
  const all = [...new Set(await opts.crawls())].sort();
  const floor = opts.since ?? opts.recorded.match(/CC-MAIN-\d{4}-\d{2}/g)?.sort()[0];
  if (!floor) return all.at(-1) ?? null;
  return all.slice(-(opts.lookback ?? CRAWL_LOOKBACK)).find((crawl) => crawl >= floor && !credited(crawl)) ?? null;
}

/** Deletes saved progress and cached boards for crawls the list now credits, which a merged refresh has finished. */
export function pruneCrawlState(progressDir: string, recorded: string): string[] {
  const removed: string[] = [];
  if (!existsSync(progressDir)) return removed;
  for (const file of readdirSync(progressDir)) {
    const crawl = /^(CC-MAIN-\d{4}-\d{2})\.(?:boards\.)?json$/.exec(file)?.[1];
    if (!crawl || !recorded.includes(commonCrawlCredit(crawl))) continue;
    rmSync(join(progressDir, file), { force: true });
    removed.push(file);
  }
  return removed;
}

interface AdvanceCrawlResult {
  /** Live boards to add: found by this run, or by an earlier one whose refresh has not merged. */
  rows: CatalogRow[];
  /** Boards the crawl names that the catalog lacks and no earlier run settled. */
  candidates: number;
  /** Boards found not answering by this run. */
  dead: number;
  unchecked: number;
  /** Boards asked this run but not answered, to try again later. */
  deferred: number;
  /** Boards set aside this run after going unanswered in MAX_DEFERRALS runs. */
  gaveUp: number;
  /** Boards whose reader could not parse them, this run. */
  unsupported: number;
  /** Every board the crawl names is settled, so the crawl can be credited. */
  finished: boolean;
}

/** Checks a crawl's uncatalogued boards, resuming after those earlier runs settled, and saves that record in `progressDir` until the list credits the crawl. */
export async function advanceCrawl(opts: {
  crawl: string;
  found: Map<string, BoardRef>;
  /** Keys (source:token, lower-cased) already in the catalog or another import. */
  known: ReadonlySet<string>;
  progressDir: string;
  legacyDir?: string;
  budgetMs: number;
  maxChecks?: number;
  gapMs?: number;
  check?: (ref: BoardRef) => Promise<Liveness>;
}): Promise<AdvanceCrawlResult> {
  const progress = loadProgress(opts.crawl, opts.progressDir, opts.legacyDir);
  // Keyed as the list dedupes, so a GoHire code and its full address are one board.
  const key = (ref: { source: string; token: string }) => boardKey(ref.source, ref.token);
  const known = new Set([...opts.known].map((k) => boardKey(k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1))));
  const settled = new Set(
    [...progress.not_answering, ...(progress.unsupported ?? []), ...(progress.gave_up ?? [])].map((k) =>
      boardKey(k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)),
    ),
  );
  const earlier = (progress.live ?? []).filter((row) => !known.has(key(row)));
  for (const row of earlier) settled.add(key(row));
  const seen = new Set<string>();
  const candidates = [...opts.found.values()].filter((ref) => {
    const k = key(ref);
    if (known.has(k) || settled.has(k) || seen.has(k) || isExcludedBoard(ref.source, ref.token)) return false;
    seen.add(k);
    return true;
  });
  const result = await liveBoards(candidates, {
    budgetMs: opts.budgetMs,
    maxChecks: opts.maxChecks,
    gapMs: opts.gapMs,
    check: opts.check,
  });
  const deferred = { ...(progress.deferred ?? {}) };
  const gaveUp: string[] = [];
  for (const k of result.deferred) {
    deferred[k] = (deferred[k] ?? 0) + 1;
    if (deferred[k]! >= MAX_DEFERRALS) {
      gaveUp.push(k);
      delete deferred[k];
    }
  }
  const answered = new Set([...result.dead, ...result.unsupported, ...result.rows.map((r) => key(r))]);
  for (const k of Object.keys(deferred)) if (answered.has(k)) delete deferred[k];
  const untried = result.unchecked - result.deferred.length - result.unsupported.length;
  const finished = untried === 0 && result.deferred.length === gaveUp.length;
  const live: LiveRow[] = [
    ...earlier,
    ...result.rows.map((row) => ({ source: row.source, token: row.token, name: row.name })),
  ];
  const next: CrawlProgress = {
    crawl: opts.crawl,
    not_answering: [...new Set([...progress.not_answering, ...result.dead])].sort(),
    unsupported: [...new Set([...(progress.unsupported ?? []), ...result.unsupported])].sort(),
    deferred,
    gave_up: [...new Set([...(progress.gave_up ?? []), ...gaveUp])].sort(),
    live,
    finished,
  };
  mkdirSync(opts.progressDir, { recursive: true });
  // One key per line, so the saved state is readable when a run needs explaining.
  writeFileSync(join(opts.progressDir, `${opts.crawl}.json`), JSON.stringify(next, null, 2) + "\n");
  // The repository's old checkpoint is no longer needed once the crawl is settled.
  if (finished && opts.legacyDir && opts.legacyDir !== opts.progressDir) {
    rmSync(join(opts.legacyDir, `${opts.crawl}.json`), { force: true });
  }
  return {
    rows: live.map((row) => ({ ...row, industry: "", country: "" })),
    candidates: candidates.length,
    dead: result.dead.length,
    unchecked: untried,
    deferred: result.deferred.length - gaveUp.length,
    gaveUp: gaveUp.length,
    unsupported: result.unsupported.length,
    finished,
  };
}

/** Bump when the prefixes or the URL-to-board rules change, so a cached list is rebuilt from the index. */
const CRAWL_EXTRACTOR_VERSION = 1;

const KNOWN_SOURCES = new Set<string>(BOARD_SOURCES);

/** Whether a cached board list is an array of [source, token] pairs naming platforms this build reads. */
function validPairs(value: unknown): value is Array<[string, string]> {
  return (
    Array.isArray(value) &&
    value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string" &&
        KNOWN_SOURCES.has(pair[0]) &&
        pair[1].trim() !== "",
    )
  );
}

/** A crawl's boards from the cache an earlier run saved, else read from the index and cached; exclusions are rechecked and boards deduped as the list dedupes either way. */
export async function cachedCrawlBoards(
  crawl: string,
  dir: string,
  read: () => Promise<Map<string, BoardRef>>,
): Promise<{ boards: Map<string, BoardRef>; fromCache: boolean }> {
  const path = join(dir, `${crawl}.boards.json`);
  let pairs: Array<[string, string]> | null = null;
  try {
    const raw = rec(JSON.parse(readFileSync(path, "utf8")));
    // Trusted whole or not at all: one malformed pair means the file is damaged, and a shortened list would credit a crawl whose boards were never checked.
    if (text(raw.crawl) === crawl && raw.extractor === CRAWL_EXTRACTOR_VERSION && validPairs(raw.boards))
      pairs = raw.boards;
  } catch {
    // No cache, or an unreadable one: the index is read again.
  }
  const fromCache = pairs !== null;
  if (!pairs) {
    const found = await read();
    pairs = [...found.values()].map((ref) => [ref.source, ref.token]);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify({ crawl, extractor: CRAWL_EXTRACTOR_VERSION, boards: pairs }) + "\n");
  }
  const boards = new Map<string, BoardRef>();
  for (const [source, token] of pairs) {
    if (isExcludedBoard(source, token)) continue;
    const key = boardKey(source, token);
    if (!boards.has(key)) boards.set(key, { source: source as BoardSource, token });
  }
  return { boards, fromCache };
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
