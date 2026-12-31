import { gunzipSync } from "node:zlib";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { log } from "../log.js";
import { countryName } from "./location.js";
import { isExcludedBoard } from "./sources.js";
import { FIXTURE_BOARDS } from "./fixtureBoards.js";
// eslint-disable-next-line import-x/no-cycle -- see the matching note in learnedBoards.ts
import {
  readLearned,
  learnedFromCatalogRows,
  learnedEnabled,
  learnedVersion,
  resetShippedKeyCache,
} from "./learnedBoards.js";
import type { BoardRef, BoardSource } from "./expandBoards.js";

/**
 * A catalog of *boards*, and never of postings.
 *
 * There is no global "search Ashby for QA" API. Every one of these platforms
 * publishes a per-company board and nothing else, so a role like "QA" can only
 * reach an ATS once something has revealed which board tokens exist. Until now
 * the only thing that revealed them was a search engine — and search ranks on
 * accumulated links, so a board that has never been linked is invisible, and so
 * is every posting on it. That is exactly how the Aug 25 run missed Second
 * Nature's Staff QA role (#5).
 *
 * The catalog closes that hole by shipping the token list. What it must not do
 * is become a job database. The line is drawn precisely:
 *
 *   - It stores a board's identity — platform, token, name, industry, country.
 *   - It stores no posting, no title, no timestamp, and no salary.
 *   - Nothing it holds is ever reported to a caller as fact about a job. Every
 *     posting still comes from a live ATS fetch through expand_boards, and
 *     every timestamp still comes from the ATS itself.
 *
 * That is what keeps it a hint index rather than an aggregator: a row that has
 * gone stale costs one wasted HTTP request and a warning. It cannot produce a
 * wrong answer, only a missed one — and a missed one is what we already have.
 * Recall degrades as the export ages; correctness does not.
 */
export interface CatalogRow {
  source: BoardSource;
  /** The board token, exactly as expand_boards wants it. */
  token: string;
  name: string;
  /** Lowercased dataset industry, free text — "computer software" and so on. */
  industry: string;
  /** Lowercased dataset country. */
  country: string;
  /**
   * Only present when the board's public URL cannot be derived from the token.
   * Storing it for all ninety thousand rows would double the shipped file to
   * restate what a template already says.
   */
  career_url?: string;
}

/** A page of the catalog, plus everything needed to page it honestly. */
export interface CatalogResult {
  boards: BoardRef[];
  rows: CatalogRow[];
  /** Size of the filtered slice *before* the cap — never the page length. */
  total: number;
  limit: number;
  offset: number;
  /** Where the next page starts, or null when there is no honest next page. */
  next_offset: number | null;
  /** True only when this one page is the entire filtered slice. */
  complete: boolean;
  catalog_version: string;
  warnings: string[];
}

export interface CatalogFilter {
  sources?: string[];
  country?: string;
  industry?: string;
  limit?: number;
  offset?: number;
  /**
   * Page through a large slice that carries no industry filter. Off by default:
   * a full platform is thousands of boards, and expanding it a page at a time
   * is a crawl wearing a filter's clothes.
   */
  allow_unfiltered?: boolean;
  /**
   * Keep boards whose industry or country is simply not recorded.
   *
   * A third of the catalog has neither: every board imported from a published
   * board list rather than the dataset, which is all of Teamtailor, Recruitee
   * and Workable. Filtering strictly means an `industry` filter reads as
   * "industry is X *and we happen to know it*", so a Teamtailor sweep matched
   * none of its 2,698 boards. Off by default, because a filter should narrow;
   * on where reach matters more than precision, as in a sweep.
   */
  include_unclassified?: boolean;
}

/** Default boards per page. Fifty is what the experiments in #8 were run at. */
export const CATALOG_LIMIT_DEFAULT = 50;
/** Hard ceiling per call, whatever the caller asks for. */
export const CATALOG_LIMIT_MAX = 200;
/**
 * Above this many boards, a slice with no industry filter is too broad to page
 * without saying so out loud.
 */
export const UNFILTERED_SLICE_MAX = 1000;

/**
 * Dataset ATS label → the source expand_boards knows it by.
 *
 * Deliberately partial. The dataset labels thirty-two platforms; twenty of them
 * have a fetcher here. An unmapped label maps to null rather than to a guess,
 * because a row that cannot be expanded is worse than no row: it looks like
 * coverage and behaves like a dead end.
 */
const ATS_TO_SOURCE: Record<string, BoardSource> = {
  ashbyhq: "ashby",
  ashby: "ashby",
  greenhouse: "greenhouse",
  lever: "lever",
  smartrecruiters: "smartrecruiters",
  breezy: "breezy",
  breezyhr: "breezy",
  workday: "workday",
  rippling: "rippling",
  paylocity: "paylocity",
  join: "join",
  ultipro: "ultipro",
  personio: "personio",
  jobvite: "jobvite",
  adp: "adp",
  oracle: "oracle",
  jazzhr: "jazzhr",
  isolved: "isolved",
  jobscore: "jobscore",
  gohire: "gohire",
  bamboohr: "bamboohr",
  applicantpro: "applicantpro",
  trakstar: "trakstar",
  // The dataset's own spellings. Mapping only the tidy names dropped 2,384
  // companies on two platforms this tool can read perfectly well.
  trakstar_hire: "trakstar",
  recruiterbox: "trakstar",
  oracle_hcm: "oracle",
  oraclecloud: "oracle",
  pinpoint: "pinpoint",
  teamtailor: "teamtailor",
  recruitee: "recruitee",
  workable: "workable",
  jobdiva: "jobdiva",
  zoho: "zoho",
  dayforce: "dayforce",
  gem: "gem",
};

/** Maps a dataset ATS label to a board source, or null when we cannot expand it. */
export function atsToSource(ats: string | null | undefined): BoardSource | null {
  const key = (ats ?? "").trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(ATS_TO_SOURCE, key) ? ATS_TO_SOURCE[key]! : null;
}

/** Where each platform serves a board, given its token. */
const CAREER_URL: Record<BoardSource, (token: string) => string> = {
  greenhouse: (t) => `https://job-boards.greenhouse.io/${t}`,
  lever: (t) => `https://jobs.lever.co/${t}`,
  ashby: (t) => `https://jobs.ashbyhq.com/${t}`,
  smartrecruiters: (t) => `https://jobs.smartrecruiters.com/${t}`,
  breezy: (t) => `https://${t}.breezy.hr/`,
  workday: (t) => `https://${t.split("/")[0]}.myworkdayjobs.com/${t.split("/")[1] ?? ""}`,
  rippling: (t) => `https://ats.rippling.com/${t}/jobs`,
  paylocity: (t) => `https://recruiting.paylocity.com/recruiting/jobs/All/${t}`,
  join: (t) => `https://join.com/companies/${t}`,
  // <tenant>/<board uuid>, served under UKG's own host — not a subdomain.
  ultipro: (t) => `https://recruiting2.ultipro.com/${t.split("/")[0]}/JobBoard/${t.split("/")[1] ?? ""}`,
  personio: (t) => `https://${t}.jobs.personio.de/`,
  jobvite: (t) => `https://jobs.jobvite.com/${t}`,
  adp: (t) => `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${t}`,
  oracle: (t) => `https://${t.split(":")[0]}/hcmUI/CandidateExperience/en/sites/${t.split(":")[1] ?? "CX_1"}`,
  jazzhr: (t) => `https://${t}.applytojob.com/apply`,
  isolved: (t) => `https://${t}.isolvedhire.com/jobs/`,
  jobscore: (t) => `https://careers.jobscore.com/careers/${t}`,
  gohire: (t) => `https://jobs.gohire.io/${t}${t.includes("-") ? "/" : ""}`,
  bamboohr: (t) => `https://${t}.bamboohr.com/careers`,
  applicantpro: (t) => `https://${t}.applicantpro.com/jobs/`,
  trakstar: (t) => `https://${t}.hire.trakstar.com/`,
  pinpoint: (t) => `https://${t}.pinpointhq.com/`,
  teamtailor: (t) => `https://${t}.teamtailor.com/jobs`,
  recruitee: (t) => `https://${t}.recruitee.com/`,
  workable: (t) => `https://apply.workable.com/${t}/`,
  gem: (t) => `https://jobs.gem.com/${t}`,
  jobdiva: (t) => `https://${t.split(":")[0]}.jobdiva.com/`,
  // One board, and its token is decorative.
  apple: () => "https://jobs.apple.com/en-us/search",
  // The region rides in the token: "acme" is .com, "acme:in" the Indian data centre (see ZOHO_REGIONS in zoho.ts).
  zoho: (t) => {
    const at = t.lastIndexOf(":");
    const region = at < 0 ? "com" : t.slice(at + 1);
    const sub = at < 0 ? t : t.slice(0, at);
    return `https://${sub}.zohorecruit.${region}/jobs/Careers`;
  },
  dayforce: (t) => `https://jobs.dayforcehcm.com/en-US/${t}/CANDIDATEPORTAL/jobs`,
};

/** The public board URL for a row: the stored one if any, else the derived one. */
export function careerUrl(row: CatalogRow): string {
  if (row.career_url) return row.career_url;
  return CAREER_URL[row.source](row.token);
}

/** Trailing slashes and case are not a difference worth storing a URL over. */
function sameUrl(a: string, b: string): boolean {
  const trim = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "");
  return trim(a) === trim(b);
}

/**
 * Reads a board back out of a URL — expand_boards' own `boardFromUrl`, injected
 * rather than imported.
 *
 * Injected because catalog.ts must not depend on expandBoards.ts: the name
 * lookup below is wired into board resolution, and importing in both directions
 * would make a cycle out of two modules that are perfectly happy as a leaf and
 * a caller. The export script passes the real one.
 */
export type BoardResolver = (url: string) => { source: string; token: string } | null;

/** One row of the Hugging Face companies dataset, as the export script reads it. */
export interface DatasetRow {
  name?: string | null;
  ats?: string | null;
  slug?: string | null;
  career_url?: string | null;
  industry?: string | null;
  country?: string | null;
}

/**
 * Turns a dataset row into a catalog row, or drops it.
 *
 * Dropped rather than repaired, in both cases: a row with no slug names no
 * board, and a row on a platform with no fetcher cannot be expanded. Neither
 * is worth shipping.
 */
/**
 * Puts a token in the form the platform actually answers to.
 *
 * Two ways a token reaches nothing. A subdomain platform is case-insensitive in
 * DNS, so "Adgistics" fetches fine but dedupes as a second board beside
 * "adgistics". And a token that arrives percent-encoded gets encoded a second
 * time when the board is fetched — "1st%20formations" becomes
 * "1st%2520formations" and reaches no board at all.
 */
export function normalizeToken(source: BoardSource, token: string): string {
  let out = token;
  if (/%[0-9a-f]{2}/i.test(out)) {
    try {
      out = decodeURIComponent(out);
    } catch {
      // A malformed escape is not worth losing the row over.
    }
  }
  // Only where the token is a hostname label. Elsewhere — Workday sites,
  // Oracle sites, Greenhouse and Lever paths — case can be meaningful.
  const SUBDOMAIN_TOKENS: BoardSource[] = [
    "trakstar",
    "applicantpro",
    "isolved",
    "pinpoint",
    "bamboohr",
    "jazzhr",
    "breezy",
    "teamtailor",
    "recruitee",
    "personio",
    "zoho",
    "workable",
  ];
  if (SUBDOMAIN_TOKENS.includes(source)) out = out.toLowerCase();
  return out.trim();
}

export function rowFromDataset(raw: DatasetRow, resolve?: BoardResolver): CatalogRow | null {
  const source = atsToSource(raw.ats);
  const token = (raw.slug ?? "").trim();
  if (!source || !token) return null;

  const row: CatalogRow = {
    source,
    token: normalizeToken(source, token),
    name: (raw.name ?? "").trim(),
    industry: (raw.industry ?? "").trim().toLowerCase(),
    country: (raw.country ?? "").trim().toLowerCase(),
  };
  const url = (raw.career_url ?? "").trim();
  // Keep the URL only when it says something the token does not. The dataset
  // spells the same board many ways — boards.greenhouse.io against
  // job-boards.greenhouse.io, ADP with an extra menu parameter — and storing
  // thirty thousand cosmetic variants would be a third of the file spent
  // restating the token. A URL that resolves back to this same board is
  // therefore dropped; a white-label careers host, which resolves to nothing,
  // is the only route in and is kept.
  if (url && !sameUrl(url, CAREER_URL[source](row.token))) {
    const ref = resolve?.(url);
    if (ref?.source === source && ref.token !== row.token) {
      // The URL wins. It is what the company publishes, while the slug is a
      // dataset artefact — and for whole platforms the slug simply cannot
      // address a board: Paylocity keys on a UUID and treats the name as
      // decorative, Oracle's token is a host and a site. An audit of the export
      // found 11,687 rows, one in eight, whose slug reached nothing at all.
      //
      // Same platform only. A careers page linking to a *different* platform is
      // a second board, not a correction, and adopting across platforms would
      // repoint a company at somebody else's postings.
      row.token = normalizeToken(source, ref.token);
    } else if (!(ref?.source === source && ref.token === row.token)) {
      row.career_url = url;
    }
  }
  return row;
}

/** The field order the shipped file is written with. */
const FIELDS = ["source", "token", "name", "industry", "country", "career_url"] as const;

export interface EncodedCatalog {
  version: string;
  generated_at?: string;
  source_dataset?: string;
  fields: readonly string[];
  rows: Array<Array<string>>;
}

export interface CatalogMeta {
  version: string;
  generated_at?: string;
  source_dataset?: string;
}

/** Keeps every `source_dataset` entry already recorded and appends each new one once. */
export function mergeAttribution(previous: string | undefined, entries: readonly string[]): string {
  const kept = (previous ?? "")
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry && !kept.includes(entry)) kept.push(entry);
  }
  return kept.join("; ");
}

/** Whether an export can skip its write: only when no row changed and no crawl was newly credited, since a crawl that added nothing must still be recorded as read. */
export function catalogUnchanged(
  current: EncodedCatalog | null,
  next: EncodedCatalog,
  newCredits: readonly string[],
): boolean {
  if (current === null || JSON.stringify(current.rows) !== JSON.stringify(next.rows)) return false;
  const recorded = (current.source_dataset ?? "").split(";").map((e) => e.trim());
  return newCredits.every((credit) => recorded.includes(credit));
}

/**
 * Encodes rows as arrays rather than objects. Ninety thousand rows of repeated
 * keys is the difference between a 19 MB file and a 7.7 MB one, and the whole
 * point of the shipped catalog is that it fits in the package.
 */
export function encodeCatalog(rows: CatalogRow[], meta: CatalogMeta): EncodedCatalog {
  const kept = new Map<string, string[]>();
  for (const row of rows) {
    const encoded = [row.source, row.token, row.name, row.industry, row.country, row.career_url ?? ""];
    // The same token on two platforms is two boards; the same one twice, in any capitals, is not, and the first row keeps it while a later one only fills its gaps.
    const first = kept.get(boardKey(row.source, row.token));
    if (!first) kept.set(boardKey(row.source, row.token), encoded);
    else for (let i = 2; i < encoded.length; i++) if (!first[i]) first[i] = encoded[i]!;
  }
  return { ...meta, fields: FIELDS, rows: [...kept.values()] };
}

/** A board's key with capitals folded, and GoHire's address cut to its code: the platforms read "GUI1004GGINC" and "gui1004gginc" as one board, so the list holds it once. */
export function boardKey(source: string, token: string): string {
  const folded = token.trim().toLowerCase();
  // GoHire's code ("fivs9w8z") and its full address ("the-27th-parallel-fivs9w8z") reach one board; the code is the address's last part.
  return `${source}:${source === "gohire" ? folded.slice(folded.lastIndexOf("-") + 1) : folded}`;
}

const FIXTURE_KEYS = new Set(
  [...FIXTURE_BOARDS].map((k) => boardKey(k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1))),
);

/** Whether this board is a known test fixture rather than an employer, by the list's own identity: capitals and surrounding spaces do not make a different board. */
export function isFixtureBoard(source: string, token: string): boolean {
  return FIXTURE_KEYS.has(boardKey(source, token));
}

/** The rows registry imports add to a list, each once in any capitals and credited to the first import that offered it, with excluded boards set aside. */
export function importedBoards(
  existing: CatalogRow[],
  imports: Array<{ credit: string; rows: CatalogRow[] }>,
): { added: Array<{ row: CatalogRow; from: string }>; excluded: CatalogRow[] } {
  const known = new Set(existing.map((row) => boardKey(row.source, row.token)));
  const added: Array<{ row: CatalogRow; from: string }> = [];
  const excluded: CatalogRow[] = [];
  for (const { credit: from, rows } of imports) {
    for (const row of rows) {
      const key = boardKey(row.source, row.token);
      if (known.has(key)) continue;
      known.add(key);
      // Excluded for everyone, whichever registry lists it, as mergeContributions does for contributions.
      if (isExcludedBoard(row.source, row.token)) excluded.push(row);
      else added.push({ row, from });
    }
  }
  return { added, excluded };
}

export function decodeCatalog(encoded: EncodedCatalog): CatalogMeta & { rows: CatalogRow[] } {
  const fields = encoded.fields ?? [];
  if (fields.length !== FIELDS.length || FIELDS.some((f, i) => fields[i] !== f)) {
    throw new Error(`catalog field order is ${JSON.stringify(fields)}, expected ${JSON.stringify(FIELDS)}`);
  }
  const rows: CatalogRow[] = encoded.rows.map(([source, token, name, industry, country, url]) => {
    const row: CatalogRow = {
      source: source as BoardSource,
      token: token ?? "",
      name: name ?? "",
      industry: industry ?? "",
      country: country ?? "",
    };
    if (url) row.career_url = url;
    return row;
  });
  return { version: encoded.version, generated_at: encoded.generated_at, source_dataset: encoded.source_dataset, rows };
}

/** Free-text dataset values need the same flattening on both sides of a compare. */
function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** A country compared in one spelling, so "US" and "usa" find the boards recorded as "united states". */
function normCountry(value: string | null | undefined): string {
  return norm(countryName(value));
}

/**
 * Filters the catalog down to a page of boards.
 *
 * Takes no job title, by design. Titles are matched against postings that have
 * actually been fetched, in expand_boards, where widening a role costs nothing
 * because the board is already in memory. A title here would only ever filter
 * company names, which is not the same question and answers it wrongly.
 */
/** The one filter both the paged view and a whole-slice read share. */
function filterRows(
  catalog: CatalogRow[],
  filter: { sourceSet: Set<string> | null; country: string; industry: string; keepUnknown: boolean },
  onUnclassified: () => void,
): CatalogRow[] {
  const { sourceSet, country, industry, keepUnknown } = filter;
  return catalog.filter((row) => {
    if (sourceSet && !sourceSet.has(row.source)) return false;
    for (const [wanted, value] of [
      [country, normCountry(row.country)],
      [industry, norm(row.industry)],
    ] as const) {
      if (!wanted) continue;
      if (!value) {
        // Unknown, not different. Counted either way so the caller can see
        // what a filter cost them.
        onUnclassified();
        if (!keepUnknown) return false;
        continue;
      }
      if (value !== wanted) return false;
    }
    return true;
  });
}

/**
 * Every board matching a filter, in one pass.
 *
 * catalogBoards answers a *page*, and answering one costs a filter of the whole
 * catalog — 126,000 rows. A caller that wants the whole slice and reaches for
 * pages therefore pays that once per page: a 48,000-board slice is 967 pages
 * and 122 million row tests, which measured at 42 seconds and spent a sweep's
 * entire budget before a single board was read. The sweep wants the slice, not
 * a page, so it should ask for the slice.
 */
export function catalogSliceRows(filter: CatalogFilter, catalog: CatalogRow[] = loadCatalog()): CatalogRow[] {
  const sources = (filter.sources ?? []).map(norm).filter(Boolean);
  return filterRows(
    catalog,
    {
      sourceSet: sources.length ? new Set(sources) : null,
      country: normCountry(filter.country),
      industry: norm(filter.industry),
      keepUnknown: filter.include_unclassified ?? false,
    },
    () => {},
  );
}

/**
 * The same slice as board identities alone.
 *
 * A caller that means to *order* the slice wants the rows, because the industry
 * is on the row and nowhere else — dropping it here and looking it up again
 * later would mean a second pass over 126,000 rows to recover a field this
 * function was already holding.
 */
export function catalogSlice(filter: CatalogFilter, catalog: CatalogRow[] = loadCatalog()): BoardRef[] {
  return catalogSliceRows(filter, catalog).map(({ source, token }) => ({ source, token }));
}

export function catalogBoards(filter: CatalogFilter, catalog: CatalogRow[] = loadCatalog()): CatalogResult {
  const warnings: string[] = [];
  // 0 means the whole slice. The page cap is a convenience for a caller who
  // wants one screenful, never a ceiling on what can be read: a run that must
  // reach every board needs the whole list, and paging 126,000 boards 200 at a
  // time is a way to lose count, not a safety feature.
  const asked = Math.trunc(filter.limit ?? CATALOG_LIMIT_DEFAULT);
  const limit = asked <= 0 ? Number.POSITIVE_INFINITY : Math.min(CATALOG_LIMIT_MAX, Math.max(1, asked));
  const offset = Math.max(0, Math.trunc(filter.offset ?? 0));

  const sources = (filter.sources ?? []).map(norm).filter(Boolean);
  const sourceSet = sources.length ? new Set(sources) : null;
  const country = normCountry(filter.country);
  const industry = norm(filter.industry);

  const keepUnknown = filter.include_unclassified ?? false;
  let unclassified = 0;

  const slice = filterRows(catalog, { sourceSet, country, industry, keepUnknown }, () => unclassified++);

  const total = slice.length;
  const rows = slice.slice(offset, offset + limit);
  const complete = offset === 0 && total <= limit;
  let next: number | null = offset + limit < total ? offset + limit : null;

  // A broad slice with no industry filter is the shape that turns paging into
  // crawling. It still gets its first page — refusing outright would just make
  // the tool useless for a caller who has no industry in mind — but it does not
  // get to page on by default.
  if (!industry && total > UNFILTERED_SLICE_MAX && !filter.allow_unfiltered) {
    warnings.push(
      `This slice is ${total} boards with no industry filter. Serving the first ${rows.length} only: ` +
        "narrow it with `industry`, or pass `allow_unfiltered` to page the whole platform.",
    );
    next = null;
  }
  if (unclassified && !keepUnknown) {
    warnings.push(
      `${unclassified} board(s) were excluded for having no industry or country recorded — a third of the catalog ` +
        "carries neither, because it was imported from a board list rather than the company dataset. " +
        "Pass `include_unclassified` to keep them.",
    );
  }
  if (!complete) {
    warnings.push(
      `Catalog slice ${offset + 1}-${offset + rows.length} of ${total} board(s). ` +
        "The catalog is a partial list of boards, not a list of every employer — search still finds the ones it does not know.",
    );
  }

  return {
    boards: rows.map(({ source, token }) => ({ source, token })),
    rows,
    total,
    // 0 means no limit, as the caller asked; Infinity is not JSON and Zod 4 refuses it in structured output.
    limit: Number.isFinite(limit) ? limit : 0,
    offset,
    next_offset: next,
    complete,
    catalog_version: catalogVersion(catalog),
    warnings,
  };
}

/** Legal suffixes are not part of a company's identity; word stems are. */
export const LEGAL_SUFFIXES: ReadonlySet<string> = new Set([
  "inc",
  "llc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "gmbh",
  "plc",
  "sa",
  "bv",
  "ag",
  "the",
]);

/**
 * Flattens a company name to the form two spellings of it share.
 *
 * Exact after normalising, never fuzzy. "Embrace" and "Embrace Software Inc."
 * are two different companies on two different platforms, and a prefix match
 * would hand back Greenhouse's `embrace` for a Zoho employer — a wrong board is
 * a wrong answer, which is worse than no answer.
 */
export function normalizeCompanyName(name: string): string {
  const cleaned = (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const words = cleaned.split(" ").filter((w) => !LEGAL_SUFFIXES.has(w));
  return words.join(" ");
}

/**
 * Every board whose name matches, exactly, after normalising.
 *
 * Returns all candidates rather than picking one: a name on two platforms is
 * genuinely ambiguous, and the caller knows things the catalog does not.
 */
export function lookupByName(
  name: string,
  catalog: CatalogRow[] = loadCatalog(),
  opts: { source?: string } = {},
): CatalogRow[] {
  const wanted = normalizeCompanyName(name);
  if (!wanted) return [];
  // About a third of the catalog was imported from a board list rather than the
  // company dataset, and those rows carry the token as their name — Wedgewood
  // Pharmacy's Greenhouse board is stored as "wedgewoodpharmacy". Comparing
  // word-for-word, the real name never matches its own row, and the tool
  // reports "the catalog does not know Wedgewood Pharmacy" about a board it is
  // holding. So a spaceless form is compared too, which is exactly the shape a
  // board token takes.
  const squashed = wanted.replace(/[\s-]/g, "");
  const source = norm(opts.source);
  return catalog.filter((row) => {
    if (source && row.source !== source) return false;
    const rowName = normalizeCompanyName(row.name);
    return rowName === wanted || rowName.replace(/[\s-]/g, "") === squashed;
  });
}

/** Industries present in a slice, largest first — so a caller can pick a real one. */
export function catalogIndustries(
  catalog: CatalogRow[] = loadCatalog(),
  filter: Pick<CatalogFilter, "sources" | "country"> = {},
): Array<{ industry: string; boards: number }> {
  const sources = (filter.sources ?? []).map(norm).filter(Boolean);
  const sourceSet = sources.length ? new Set(sources) : null;
  const country = normCountry(filter.country);
  const counts = new Map<string, number>();
  for (const row of catalog) {
    if (sourceSet && !sourceSet.has(row.source)) continue;
    if (country && normCountry(row.country) !== country) continue;
    if (!row.industry) continue;
    counts.set(row.industry, (counts.get(row.industry) ?? 0) + 1);
  }
  return [...counts]
    .map(([industry, boards]) => ({ industry, boards }))
    .sort((a, b) => b.boards - a.boards || a.industry.localeCompare(b.industry));
}

/** Boards per source across the whole catalog, largest first. */
export function countCatalog(catalog: CatalogRow[] = loadCatalog()): Array<{ source: BoardSource; boards: number }> {
  const counts = new Map<BoardSource, number>();
  for (const row of catalog) counts.set(row.source, (counts.get(row.source) ?? 0) + 1);
  return [...counts]
    .map(([source, boards]) => ({ source, boards }))
    .sort((a, b) => b.boards - a.boards || a.source.localeCompare(b.source));
}

// ---------------------------------------------------------------------------
// Loading the shipped file
// ---------------------------------------------------------------------------

/**
 * Drops rows whose token cannot address their own board.
 *
 * An audit of the export found 11,687 such rows — one in eight — each of them
 * a board that looked like coverage and reached nothing: a Paylocity company
 * name where the board is keyed by UUID, an Oracle stub where the token is a
 * whole host and site, a token that had been percent-encoded twice. Every one
 * was a silent loss, and finding them took a deliberate audit.
 *
 * So the audit becomes a gate. A row ships only if the URL its own token
 * produces reads back as that same board, which is exactly the round trip a
 * search hit makes. Structural and free: no network, no probing, nothing to
 * rate-limit — it asks whether a row is *addressable*, not whether the company
 * is still hiring.
 */
export function gateCatalog(
  rows: CatalogRow[],
  resolve: BoardResolver,
): { kept: CatalogRow[]; rejected: Array<{ row: CatalogRow; reason: string }> } {
  const kept: CatalogRow[] = [];
  const rejected: Array<{ row: CatalogRow; reason: string }> = [];

  for (const row of rows) {
    if (isFixtureBoard(row.source, row.token)) {
      rejected.push({ row, reason: "a test fixture or a vendor's demo board, not an employer's board" });
      continue;
    }
    const url = careerUrl(row);
    const ref = resolve(url);
    if (ref && ref.source === row.source && ref.token === row.token) {
      kept.push(row);
      continue;
    }
    rejected.push({
      row,
      reason: ref
        ? `token does not address its own board: ${url} reads back as ${ref.source}:${ref.token}`
        : `token does not address any board: ${url} names none`,
    });
  }
  return { kept, rejected };
}

/** Where the built package keeps the export. */
export const CATALOG_FILE = "boards-v1.json.gz";

let cached: { rows: CatalogRow[]; shipped: CatalogRow[]; version: string } | null = null;
/** The learned-boards version the cached rows were merged at. */
let mergedLearnedAt = -1;
let shippedMeta: CatalogMeta | null = null;
const versions = new WeakMap<CatalogRow[], string>();

function catalogVersion(catalog: CatalogRow[]): string {
  if (cached && catalog === cached.rows) return cached.version;
  return versions.get(catalog) ?? "unversioned";
}

function catalogPath(): string {
  // dist/src/core/catalog.js → the repo's data/catalog, in both source and build
  // layouts, because the build mirrors the tree under dist/.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const candidates = [
    new URL(`../../../data/catalog/${CATALOG_FILE}`, import.meta.url),
    new URL(`../../data/catalog/${CATALOG_FILE}`, import.meta.url),
  ].map((u) => fileURLToPath(u));
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return candidates[0] ?? here;
}

/**
 * Loads the shipped catalog, once.
 *
 * Deliberately synchronous and local: no network at request time, no Hugging
 * Face dependency, nothing to authenticate against. A missing file is not fatal
 * — every other route into expand_boards still works — so it degrades to an
 * empty catalog and says so.
 */
export function loadCatalog(): CatalogRow[] {
  if (cached) {
    // A board learned since this was merged belongs in it. Otherwise every
    // discovery tool is worthless to the run that used it: scan_site or
    // discover_bluesky finds a board and the very next catalog_boards in the
    // same session cannot see it.
    if (learnedEnabled() && learnedVersion() !== mergedLearnedAt) {
      // In front, like the rest of the learned boards: proven to answer.
      cached.rows.unshift(...newLearned(cached.rows));
      mergedLearnedAt = learnedVersion();
    }
    return cached.rows;
  }
  const path = catalogPath();
  try {
    const decoded = decodeCatalog(JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as EncodedCatalog);
    cached = { rows: withLearned([...decoded.rows]), shipped: decoded.rows, version: decoded.version };
    mergedLearnedAt = learnedVersion();
    shippedMeta = {
      version: decoded.version,
      generated_at: decoded.generated_at,
      source_dataset: decoded.source_dataset,
    };
    versions.set(decoded.rows, decoded.version);
    log.debug("catalog loaded", { path, rows: decoded.rows.length, version: decoded.version });
  } catch (error) {
    // A missing export is not a missing catalog: whatever this tool has reached
    // for itself is still worth having.
    log.debug("catalog unavailable", { path, error: String(error) });
    cached = { rows: withLearned([]), shipped: [], version: "missing" };
    mergedLearnedAt = learnedVersion();
  }
  return cached.rows;
}

/** Each catalog's employer names by source and token, rebuilt when learned boards have grown it. */
const nameIndexes = new WeakMap<CatalogRow[], { size: number; names: Map<string, string> }>();

/** The employer the catalog records for a board, or undefined when it records none. */
export function catalogName(source: string, token: string, catalog: CatalogRow[] = loadCatalog()): string | undefined {
  let index = nameIndexes.get(catalog);
  if (!index || index.size !== catalog.length) {
    const names = new Map<string, string>();
    for (const row of catalog) if (row.name?.trim()) names.set(boardKey(row.source, row.token), row.name.trim());
    index = { size: catalog.length, names };
    nameIndexes.set(catalog, index);
  }
  // Keyed like the list dedupes, so a GoHire code upgraded in place to its full address is still found under either.
  return index.names.get(boardKey(source, token));
}

/**
 * What the loaded catalog says about itself: version, export date, size.
 *
 * Reported to callers because a hint index that cannot say how old it is
 * invites being trusted as current. A caller that knows the export is three
 * months old can weigh a missing employer accordingly, rather than concluding
 * they are not hiring.
 */
export function catalogMeta(catalog?: CatalogRow[]): CatalogMeta & { rows: number; learned?: number } {
  if (catalog && !(cached && catalog === cached.rows)) {
    return { version: versions.get(catalog) ?? "unversioned", rows: catalog.length };
  }
  const rows = catalog ?? loadCatalog();
  // Reported separately: a board this tool taught itself is a different kind of
  // claim from one the dataset shipped, and the export date says nothing about it.
  const learned = learnedEnabled() ? readLearned().length : 0;
  return { ...(shippedMeta ?? { version: cached?.version ?? "missing" }), rows: rows.length, learned };
}

/**
 * Boards this tool has reached, in front of the shipped snapshot.
 *
 * In front because they are the ones proven to answer, and because they are
 * few — a caller reading one page of a slice should see them first. A board in
 * both lists keeps the shipped row, which carries an industry and a country the
 * learned one cannot know.
 */
function withLearned(shipped: CatalogRow[]): CatalogRow[] {
  if (!learnedEnabled()) return shipped;
  const learned = newLearned(shipped);
  if (!learned.length) return shipped;
  log.debug("catalog includes learned boards", { learned: learned.length });
  return [...learned, ...shipped];
}

/** Learned boards not already in rows, one per board key, a GoHire full address kept over its bare code; a row in rows holding only the code takes the address in place. */
function newLearned(rows: CatalogRow[]): CatalogRow[] {
  const known = new Map<string, number>();
  rows.forEach((r, at) => {
    const key = boardKey(r.source, r.token);
    if (!known.has(key)) known.set(key, at);
  });
  const picked = new Map<string, CatalogRow>();
  const fullAddress = (row: CatalogRow) => row.source === "gohire" && row.token.includes("-");
  for (const row of learnedFromCatalogRows(readLearned())) {
    // Installs that ran tests against their real learned-boards file still hold these (#138).
    if (isFixtureBoard(row.source, row.token)) continue;
    const key = boardKey(row.source, row.token);
    const at = known.get(key);
    if (at !== undefined) {
      const held = rows[at]!;
      // A new object, so the shipped snapshot the rows were copied from keeps its own token.
      if (!fullAddress(held) && fullAddress(row)) rows[at] = { ...held, token: row.token };
      continue;
    }
    const held = picked.get(key);
    if (!held || (!fullAddress(held) && fullAddress(row))) picked.set(key, row);
  }
  return [...picked.values()];
}

/**
 * The catalog as shipped, without the boards this run has learned.
 *
 * Contributing means offering boards the *export* does not have. Comparing
 * against the merged catalog compares the learned boards against themselves,
 * and there is never anything to offer.
 */
export function shippedCatalog(): CatalogRow[] {
  loadCatalog();
  return cached?.shipped ?? [];
}

/** Test seam: forget the memoised catalog. */
export function resetCatalogCache(): void {
  cached = null;
  mergedLearnedAt = -1;
  shippedMeta = null;
  // The learned store memoises the shipped keys it filters against, and a test
  // that swaps the catalog file must not keep filtering against the old one.
  resetShippedKeyCache();
}
