import { createHash } from "node:crypto";

const TRACKING_PARAMS = /^(utm_|ref$|source$|gh_src$|lever-source|gclid$|fbclid$|via$)/i;

/**
 * Canonical form of an apply URL: https, no www, no tracking params, no trailing
 * slash, lowercase host. Used both as the dedupe key and as the id seed.
 */
export function normalizeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim().toLowerCase();
  }
  url.protocol = "https:";
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  // The board token is the first path segment on every ATS that puts one there,
  // and the catalog holds it in whatever case its source recorded — 528
  // SmartRecruiters boards appear as both "Miratech1" and "miratech1". Both
  // fetch, so both are read, and the same posting comes back twice under URLs
  // that differ only in that letter. Lowercasing just that segment collapses
  // them; the rest of the path is left alone because a posting id may well be
  // case-sensitive.
  {
    const segments = url.pathname.split("/");
    if (segments[1]) {
      segments[1] = segments[1].toLowerCase();
      url.pathname = segments.join("/");
    }
  }
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  url.search = url.searchParams.toString() ? `?${url.searchParams.toString()}` : "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }
  return url.toString();
}

/** Query parameters that name one posting; losing one in a redirect means the posting is no longer what the page shows. */
export const POSTING_ID_PARAMS = [
  "gh_jid",
  "jobid",
  "job_id",
  "jid",
  "requisitionid",
  "req_id",
  "reqid",
  "postingid",
  "posting_id",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Workable's posting shortcode from apply.workable.com/<account>/j/<code> or /j/<code>, which has no long digit run for the generic rule to find. */
function workableShortcode(url: URL): string | null {
  if (!url.hostname.toLowerCase().endsWith(".workable.com")) return null;
  const match = /\/j\/([a-z0-9]{6,})(?:\/|$)/i.exec(url.pathname);
  return match ? match[1]!.toLowerCase() : null;
}

/** A path segment's posting id: the whole segment when it is a number or UUID, the whole reference after the last underscore, otherwise every digit run in it. */
function segmentId(segment: string): string | null {
  if (UUID.test(segment) || /^\d+$/.test(segment)) return segment.toLowerCase();
  // A requisition reference after the last underscore, as Workday writes it (R12345, JR-0042, REQ-0042, 2026-101), read whole so JR-0042 and REQ-0042 differ.
  const suffix = /_([a-z0-9-]*\d[a-z0-9-]*)$/i.exec(segment);
  if (suffix) return suffix[1]!.toLowerCase();
  const runs = segment.match(/\d+/g) ?? [];
  return runs.some((run) => run.length >= 4) ? runs.join("-") : null;
}

/** Where a URL states its posting id, and the namespace that id belongs to, so two providers' numbers are never compared as one. */
export interface PostingIdentity {
  /** Who issued the id: a provider for ids it issues across employers, otherwise the host that served the URL. */
  namespace: string;
  id: string;
}

/** The posting's identity as the URL states it, or null when the URL carries none. */
export function postingIdentity(raw: string): PostingIdentity | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  for (const [key, value] of url.searchParams) {
    const name = key.toLowerCase();
    if (!POSTING_ID_PARAMS.includes(name) || !value.trim()) continue;
    // gh_jid is Greenhouse's own id wherever an employer embeds it, so it shares the board URL's namespace.
    return { namespace: name === "gh_jid" ? "greenhouse" : host, id: value.trim().toLowerCase() };
  }
  const workable = workableShortcode(url);
  if (workable) return { namespace: "workable", id: workable };
  const segments = url.pathname.split("/").filter(Boolean);
  // JOIN's id is the number its slug starts with; the words after it, and any -2 a renamed posting gains, are not part of it.
  if (host === "join.com" && segments[0] === "companies" && segments[2]) {
    const lead = /^(\d{4,})(?:-|$)/.exec(segments[2]);
    if (lead) return { namespace: "join", id: lead[1]! };
  }
  // Greenhouse ids are global across its board hosts, which is what makes a board URL equal to the employer's gh_jid page.
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const at = segments.indexOf("jobs");
    const id = at >= 0 ? segments[at + 1] : undefined;
    if (id && /^\d+$/.test(id)) return { namespace: "greenhouse", id };
  }
  for (let at = segments.length - 1; at >= Math.max(0, segments.length - 3); at--) {
    const id = segmentId(segments[at]!);
    // Scoped to the path before the id, locale aside, so two tenants on one host (dayforcehcm.com/en-US/acme and /acme2) never share a number.
    const tenant = segments
      .slice(0, at)
      .filter((s) => !/^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(s))
      .join("/")
      .toLowerCase();
    if (id) return { namespace: `${host}/${tenant}`, id };
  }
  return null;
}

/** The posting's own id as the URL states it, from an identity parameter or the path, or null when the URL carries none. */
export function postingIdOf(raw: string): string | null {
  return postingIdentity(raw)?.id ?? null;
}

/** Whether two URLs' stated ids agree: `same` when one issuer states equal ids, `different` when one issuer states different ids, `unrelated` when both state ids from different issuers, null when either states none. */
export function compareIdentity(a: string, b: string): { same: boolean; unrelated?: true } | null {
  const [x, y] = [postingIdentity(a), postingIdentity(b)];
  if (!x || !y) return null;
  if (x.namespace !== y.namespace) return { same: false, unrelated: true };
  return { same: x.id === y.id };
}

export function jobId(applyUrl: string): string {
  return createHash("sha256").update(normalizeUrl(applyUrl)).digest("hex").slice(0, 16);
}

const NOISE_WORDS =
  /\b(remote|hybrid|onsite|on-site|full[- ]time|part[- ]time|contract|w2|usa?|united states|hiring|apply|job|jobs|career|careers)\b/gi;

/** Loose key for fuzzy company+title matching. Order-insensitive, noise-stripped. */
export function fuzzyKey(company: string, title: string, location?: string): string {
  // Location belongs in the key. BrainStation ran three Business Development
  // Representative roles at once — London, Toronto and New York, three job ids —
  // and a company+title key collapsed them to whichever came first, so a reader
  // in New York saw only London and concluded there was nothing for them.
  //
  // It does cost the odd genuine duplicate: one opening posted to two regions
  // survives as two rows. That is the right way round — a missing job is a worse
  // failure than a repeated one.
  const where = location ? slugWords(location) : "";
  return `${slugWords(company)}|${slugWords(canonicalTitle(title))}|${where}`;
}

/** The fuzzy key, or null when the company or title normalizes to nothing, since an empty identity would group unrelated postings. */
export function fuzzyKeyOrNull(company: string, title: string, location?: string): string | null {
  if (!company || !title || !slugWords(company) || !slugWords(canonicalTitle(title))) return null;
  return fuzzyKey(company, title, location);
}

/**
 * Words employers use interchangeably in a job title, mapped to one spelling.
 *
 * The same opening is routinely posted to several geographies with the title
 * reworded a little for each: Upgrade's "Senior QA Automation **Engineer**
 * (Platform)" and "Senior QA Automation **Developer** (Platform)" went up the
 * same day with descriptions 99.9% identical. Keyed on the raw title they look
 * like two jobs.
 *
 * Kept to words that genuinely name the same job. Seniority is deliberately not
 * here — "Senior Test Engineer" and "Test Engineer" are different openings, and
 * collapsing them would hide a real one.
 */
const TITLE_SYNONYMS: Record<string, string> = {
  developer: "engineer",
  dev: "engineer",
  programmer: "engineer",
};

/**
 * Multi-word names collapsed to one token, applied before the word-level map.
 * A single word can never match a phrase, so these have to run first.
 */
const TITLE_PHRASES: Array<[RegExp, string]> = [
  // Pure abbreviation of the same words, so this is safe.
  [/quality assurance/g, "qa"],
  // "SDET" is NOT folded into "Software Engineer in Test" here, though the two
  // name the same discipline. Goods & Services ran both titles at once for
  // genuinely different openings — one Java/Selenium, one Playwright/TypeScript,
  // descriptions only 33% alike. Merging them would have deleted a real job,
  // and a missing job is a worse failure than a repeated one.
];

function canonicalTitle(title: string): string {
  const flattened = title.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const phrased = TITLE_PHRASES.reduce((text, [from, to]) => text.replace(from, to), flattened);
  return phrased
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => TITLE_SYNONYMS[word] ?? word)
    .join(" ");
}

function slugWords(value: string): string {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(NOISE_WORDS, " ")
      // Letters, numbers and combining marks in any script: an ASCII-only class erased Japanese text entirely, and every such posting shared one empty key.
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .sort()
      .join("-")
  );
}

/** Trim and drop blank role strings — shared by find_jobs, plan_search, and sweeps. */
export function normalizeRoles(roles: string[] | undefined): string[] {
  return (roles ?? []).map((r) => r.trim()).filter(Boolean);
}

/** Strips the ATS boilerplate search engines put in <title>. */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/\s*[|\-–—]\s*(job|jobs|careers?|hiring|apply now)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}
