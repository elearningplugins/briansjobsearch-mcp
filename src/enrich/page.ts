import { httpFetch, BlockedError } from "../core/http.js";
import { sourceForUrl } from "../core/sources.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { decodeEntities } from "../core/entities.js";
import { cleanTitle, normalizeUrl } from "../core/normalize.js";
import { compareIdentity, postingIdOf } from "../core/postingIdentity.js";
import { rec, text } from "../core/json.js";
import type { RawHit } from "../core/types.js";
import { parseZohoDateOpened, parseZohoField } from "../core/zoho.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** Phrases an ATS shows on a posting that is no longer accepting applications. */
export const CLOSED_MARKERS = [
  "no longer accepting applications",
  "this job is no longer available",
  "this position has been filled",
  "position is no longer available",
  "job posting is no longer active",
  "posting has expired",
  "this job has expired",
  "job not found",
  "requisition is closed",
  "we are no longer accepting applications",
];

export function looksClosed(text: string): boolean {
  return closedMarker(text) !== null;
}

/** Which closed-marker the text contains, so a rejection can quote it back. */
export function closedMarker(text: string): string | null {
  const haystack = text.toLowerCase();
  return CLOSED_MARKERS.find((marker) => haystack.includes(marker)) ?? null;
}

export interface JsonLdJobPosting {
  /** Where the posting itself lives, when the page states it. */
  url?: string;
  "@type"?: string | string[];
  title?: string;
  datePosted?: string;
  validThrough?: string;
  description?: string;
  jobLocationType?: string;
  hiringOrganization?: { name?: string } | string;
  jobLocation?: unknown;
  /**
   * schema.org MonetaryAmount. Structured and stated by the employer, so it
   * beats anything scraped out of the description prose.
   */
  baseSalary?: unknown;
}

function collectNodes(value: unknown, out: JsonLdJobPosting[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNodes(item, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as Record<string, unknown>;
  const type = node["@type"];
  const types = Array.isArray(type) ? type : [type];
  if (types.includes("JobPosting")) out.push(node as JsonLdJobPosting);
  if (node["@graph"]) collectNodes(node["@graph"], out);
  // A careers *listing* page usually wraps its postings in an ItemList, which
  // a reader written for a single job page never had to look inside.
  if (node.itemListElement) collectNodes(node.itemListElement, out);
  if (node.item) collectNodes(node.item, out);
}

/**
 * Every schema.org JobPosting on a page.
 *
 * A job page carries one; a careers listing page carries the whole board. The
 * employer publishes these because Google Jobs requires them, which is why a
 * `datePosted` here is the employer's own statement rather than a crawl date —
 * the same bar an ATS API has to clear.
 */
export function parseJobPostingsJsonLd(html: string): JsonLdJobPosting[] {
  const found: JsonLdJobPosting[] = [];
  for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      collectNodes(JSON.parse(block[1]!.trim()), found);
    } catch {
      // A malformed block is common, and costs only itself.
    }
  }
  return found;
}

/** Text reduced to its words, so markup, entities and punctuation cannot hide a match. */
export function plainWords(value: string): string {
  return decodeEntities(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** What a page calls itself: its title tag, its shared title and its main headings. */
function pageHeadings(html: string): string[] {
  const tags = [...html.matchAll(/<(title|h1)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => stripTags(m[2]!));
  return [...tags, metaContent(html, "og:title") ?? ""].map(plainWords).filter(Boolean);
}

/** Whether a title names a page rather than a job: "Careers at Acme", or "Apply | Dayforce Jobs". */
export function isPageTitle(title: string): boolean {
  const first = plainWords(title.split("|")[0]!);
  return /^(?:careers?|jobs?|apply(?: now)?|job details|(?:current |job )?openings?|open positions|recruitment)(?: (?:at|with) .*)?$/.test(
    first,
  );
}

const GATE =
  /^(?:please )?(?:sign|log) ?in\b|^login\b|^just a moment\b|^access denied\b|^attention required\b|^(?:security check|captcha)\b|\bare you (?:a )?(?:human|robot)\b|^verify(?:ing)? you are human\b|^checking your browser\b|^pardon our interruption\b/;

/** Whether a page is a sign-in or challenge screen standing where the posting should be, rather than a posting that also offers a sign-in link. */
export function isGatePage(html: string, title?: string): boolean {
  const headings = pageHeadings(html);
  const wanted = plainWords(title ?? "");
  // A job can itself be called "Login Support Specialist".
  if (wanted && !/^(?:sign|log) ?in$/.test(wanted) && headings.some((heading) => heading.includes(wanted)))
    return false;
  return headings.some((heading) => GATE.test(heading));
}

/** The links a posting's markup gives for itself. */
function statedLinks(node: JsonLdJobPosting, base: string | undefined): string[] {
  const raw = node as Record<string, unknown>;
  const main = raw.mainEntityOfPage;
  return [raw.url, raw["@id"], typeof main === "string" ? main : rec(main)["@id"]]
    .filter((link): link is string => typeof link === "string" && /^(?:https?:|\/)/i.test(link.trim()))
    .flatMap((link) => {
      try {
        return [new URL(decodeEntities(link.trim()), base).href];
      } catch {
        return [];
      }
    });
}

/** The JobPosting describing the page at `urls` (the link asked for and where it landed); null when the page holds none, or several with nothing to say which is meant. */
export function parseJobPostingJsonLd(html: string, urls: string[] = []): JsonLdJobPosting | null {
  const all = parseJobPostingsJsonLd(html);
  if (!all.length) return null;
  const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)?.[1];
  const own = [...urls];
  // A canonical link to a different posting describes that posting, not this page.
  if (
    canonical &&
    /^https?:/i.test(canonical) &&
    !urls.some((url) => compareIdentity(url, canonical)?.same === false)
  ) {
    own.push(decodeEntities(canonical));
  }
  const ids = new Set(own.map((url) => postingIdOf(url)).filter(Boolean));
  const isOwn = (node: JsonLdJobPosting) => {
    const identifier = (node as Record<string, unknown>).identifier;
    const value = typeof identifier === "object" ? rec(identifier).value : identifier;
    if ((typeof value === "string" || typeof value === "number") && ids.has(String(value).toLowerCase())) return true;
    return statedLinks(node, own[0]).some((link) =>
      own.some((url) => normalizeUrl(link) === normalizeUrl(url) || compareIdentity(link, url)?.same),
    );
  };
  const matched = all.find(isOwn);
  if (matched) return matched;
  const isOther = (node: JsonLdJobPosting) =>
    statedLinks(node, own[0]).some((link) =>
      own.some((url) => {
        const ids = compareIdentity(link, url);
        return ids !== null && !ids.same && !ids.unrelated;
      }),
    );
  const open = all.filter((node) => !isOther(node));
  const label = (node: JsonLdJobPosting) => `${plainWords(text(node.title))}|${text(node.datePosted)}`;
  if (open.length === all.length && new Set(open.map(label)).size === 1) return open[0]!;
  const headings = pageHeadings(html);
  const headed = open.filter((node) => {
    const title = plainWords(text(node.title));
    return title && headings.some((heading) => heading.includes(title));
  });
  return new Set(headed.map(label)).size === 1 ? headed[0]! : null;
}

function locationText(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(locationText).filter(Boolean).join("; ");
  const node = rec(value);
  const address = rec(node.address ?? node);
  return [address.addressLocality, address.addressRegion, address.addressCountry]
    .filter((part) => typeof part === "string")
    .join(", ");
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function metaContent(html: string, property: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`, "i");
  const content = html.match(re)?.[1];
  return content === undefined ? null : decodeEntities(content);
}

/** Paylocity writes its page date in UTC but labels it with the Central offset, so the digits are right and the zone is not; its board API confirms the true time. */
function statedDate(url: string, stated: string): Date {
  return new Date(/\/\/recruiting\.paylocity\.com\//i.test(url) ? stated.replace(/[+-]\d{2}:\d{2}$/, "Z") : stated);
}

/**
 * Last resort for the ATS platforms without a public API: fetch the page and
 * read its JSON-LD. A `datePosted` from markup is only medium confidence —
 * plenty of ATS templates emit the crawl date rather than the publish date.
 */
export async function enrichPage(hit: RawHit): Promise<EnrichedFields | null> {
  const response = await httpFetch(hit.url, {
    headers: { accept: "text/html" },
    timeoutMs: 15_000,
    retries: 1,
    publicOnly: true,
  });
  if (response.status === 404 || response.status === 410) {
    return { ...fallback(hit), closed: "gone", closedDetail: `HTTP ${response.status}` };
  }
  // A refusal is not an unreadable page, and returning null for it made a blocked posting indistinguishable from one with no job on it.
  if (response.status === 401 || response.status === 403) {
    throw new BlockedError(hit.url, response.status);
  }
  if (!response.ok) return null;

  const fullHtml = await response.text();
  // Zoho embeds `Date_Opened` near the end of a large page; a 400k head cut
  // misses it. Parse dates from the full body, then trim for everything else.
  // Zoho runs regional hosts (.in, .eu, .com.au) and custom domains, all on one path.
  const isZoho = /\.zohorecruit\.|\/jobs\/careers\/\d{6,}/i.test(hit.url);
  const zohoOpened = isZoho ? parseZohoDateOpened(fullHtml) : null;
  const zohoTitle = isZoho ? parseZohoField(fullHtml, "Posting_Title") : "";
  const zohoPlace = isZoho
    ? [parseZohoField(fullHtml, "City"), parseZohoField(fullHtml, "Country")].filter(Boolean).join(", ")
    : "";
  const html = fullHtml.slice(0, 400_000);
  const ld = parseJobPostingJsonLd(html, [hit.url, response.url].filter(Boolean));
  // A sign-in or challenge screen says nothing about the job, so its own title and name must not become the job's.
  if (!ld && isGatePage(html, hit.title)) return fallback(hit);
  const bodyText = stripTags(html);

  const marker = closedMarker(bodyText.slice(0, 8000));
  if (marker) {
    return { ...fallback(hit), closed: "stated-filled", closedDetail: `the page says "${marker}"` };
  }

  const expired = ld?.validThrough ? new Date(ld.validThrough).getTime() < Date.now() : false;
  const org = typeof ld?.hiringOrganization === "string" ? ld.hiringOrganization : ld?.hiringOrganization?.name;

  const posted = zohoOpened ? new Date(zohoOpened) : ld?.datePosted ? statedDate(hit.url, ld.datePosted) : null;
  const postedValid = posted && !Number.isNaN(posted.getTime()) ? posted : null;
  // A page that gives only a day keeps only a day, so no reader is told an hour nobody stated.
  const dayOnly = Boolean(zohoOpened) || /^\d{4}-\d{2}-\d{2}$/.test(ld?.datePosted?.trim() ?? "");

  const company = employerName(hit.url, org && decodeEntities(org), metaContent(html, "og:site_name"), html);
  const shared = metaContent(html, "og:title");
  const ownTitle = shared && !isPageTitle(shared) ? shared : undefined;
  const title = stripCompanyPrefix(
    cleanTitle(zohoTitle || decodeEntities(ld?.title ?? ownTitle ?? hit.title)),
    company,
  );
  const location = locationText(ld?.jobLocation) || zohoPlace;
  // Paylocity states the arrangement only as a label on the page: "Hybrid Remote" or "Fully Remote".
  const label = /\/\/recruiting\.paylocity\.com\//i.test(hit.url)
    ? html.match(/\b(Hybrid|Fully) Remote\s*<span>/i)?.[1]?.toLowerCase()
    : undefined;
  // Pages mark hybrid jobs TELECOMMUTE as well, so a page or title that says hybrid is believed over the markup.
  const breezyLabel = /\.breezy\.hr\//i.test(hit.url)
    ? html.match(/fa-wifi"><\/i>\s*<span[^>]*>([^<]*)/i)?.[1]
    : undefined;
  const saysHybrid =
    label === "hybrid" || /\bh[yíi]brid/i.test(breezyLabel ?? "") || /\bhybrid\b/i.test(`${location} ${title}`);
  const workplace = saysHybrid
    ? "hybrid"
    : label
      ? "remote"
      : classifyWorkplace(ld?.jobLocationType, `${location} ${title}`);

  return {
    // Platforms that put the employer in the <title> leave it on the front of
    // the job title too, so a card reads "DCM SERVICES LLC - DCM SERVICES LLC
    // - QA Engineer" once the company is shown beside it.
    title,
    company: company,
    location,
    posted_at: postedValid ? postedValid.toISOString().slice(0, dayOnly ? 10 : undefined) : null,
    freshness_confidence: postedValid ? "medium" : "low",
    apply_url: hit.url,
    snippet: (ld?.description ? stripTags(ld.description) : hit.snippet).slice(0, 400),
    source: sourceForUrl(hit.url),
    // Read from the whole page, not the 400-character snippet. Pay is usually
    // stated near the foot of a posting, so a snippet almost never carries it —
    // which is why every platform without a board API silently reported no
    // salary even when the posting stated one plainly.
    salary: salaryFromLd(ld?.baseSalary) ?? extractSalary(bodyText) ?? null,
    // TELECOMMUTE is schema.org's own word for remote and contains no "remote"
    // substring, so matching on the word alone marked fully-remote postings as
    // onsite — HomeTeams' "Remote (Work from Home)" role among them.
    workplace,
    remote: remoteForWorkplace(workplace, isRemote(ld?.jobLocationType, location, title)),
    closed: expired ? "expired" : undefined,
    closedDetail: expired ? String(ld?.validThrough) : undefined,
  };
}

/**
 * Names belonging to the ATS vendor rather than to the employer.
 *
 * Some platforms put their own brand where the company belongs. Rippling serves
 * `og:site_name: "Rippling Recruiting"`, and Paylocity states nothing at all, so
 * the hostname fallback produced the company name "recruiting". Both reached
 * reports as the employer, which is worse than saying nothing: a reader cannot
 * tell it is wrong.
 */
const VENDOR_NAMES =
  /^(?:recruiting|careers?|jobs?|ats|apply|hiring|talent|workday|greenhouse|lever|ashby|rippling|paylocity|smartrecruiters|workable|jazzhr|icims|bamboohr|breezy|personio|jobvite|isolved|paycom|dayforce|adp|ultipro|oracle|zoho)\b/i;

/**
 * The employer behind a posting, preferring whoever is most likely to be right.
 *
 * schema.org `hiringOrganization` first, since the employer filled it in. Then
 * the URL, because on every ATS the token names the employer even when the page
 * does not. Only then the page's own metadata, and never a value that is really
 * the ATS's brand.
 */
export function employerName(
  url: string,
  fromJsonLd: string | null | undefined,
  fromMeta: string | null | undefined,
  html: string,
): string {
  const usable = (value: string | undefined | null): string | null => {
    const trimmed = (value ?? "").trim();
    if (!trimmed || VENDOR_NAMES.test(trimmed)) return null;
    return trimmed;
  };

  return (
    usable(fromJsonLd) ??
    usable(companyFromAtsUrl(url)) ??
    usable(fromMeta) ??
    usable(companyFromTitleTag(html)) ??
    companyFromHost(url)
  );
}

/**
 * The employer as the URL states it.
 *
 * Paylocity's path carries a readable company name before the job title, and
 * Rippling's first path segment is the employer's own slug — both are right
 * where the page's metadata is wrong or missing.
 */
export function companyFromAtsUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));

  if (host.endsWith("paylocity.com")) {
    // /recruiting/jobs/Details/<id>/<COMPANY>/<Job-Title>
    const index = segments.findIndex((s2) => /^\d+$/.test(s2));
    return index >= 0 && segments[index + 1] ? prettify(segments[index + 1]) : null;
  }
  if (host.endsWith("rippling.com") || host.endsWith("rippling-ats.com")) {
    return segments[0] ? prettify(segments[0]) : null;
  }
  if (host.endsWith("applytojob.com")) return prettify(host.replace(/\.applytojob\.com$/, ""));
  if (host.endsWith("isolvedhire.com")) return prettify(host.replace(/\.isolvedhire\.com$/, ""));
  if (host.endsWith(".zohorecruit.com")) {
    const sub = host.slice(0, -".zohorecruit.com".length);
    return sub && sub !== "www" ? prettify(sub) : null;
  }
  return null;
}

/** Drops a leading company name from a job title, when it is exactly that. */
export function stripCompanyPrefix(title: string, company: string): string {
  if (!company || company.length < 2) return title;
  const trimmed = title.trim();
  const lowerTitle = trimmed.toLowerCase();
  const lowerCompany = company.trim().toLowerCase();
  if (!lowerTitle.startsWith(lowerCompany)) return trimmed;

  const rest = trimmed
    .slice(company.length)
    .replace(/^\s*[-|–—:]\s*/, "")
    .trim();
  // Only when something recognisable is left: a posting genuinely titled after
  // the company must not be emptied.
  return rest.length >= 3 ? rest : trimmed;
}

/** "DCM SERVICES LLC - QA Engineer" -> "DCM SERVICES LLC". */
function companyFromTitleTag(html: string): string | null {
  const title = html.match(/<title[^>]*>([^<]*)</i)?.[1];
  if (!title) return null;
  const [first] = title.split(/\s+[-|–]\s+/);
  const trimmed = (first ?? "").trim();
  return trimmed.length >= 2 && trimmed.length <= 60 ? trimmed : null;
}

/** "planhub-inc" -> "Planhub Inc". Separators and casing only, never guessing. */
function prettify(slug: string): string {
  return slug
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => (w === w.toUpperCase() && w.length > 1 ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

/** Whether a posting is remote, in the several vocabularies used to say so. */
export function isRemote(jobLocationType: unknown, location: string, title: string): boolean {
  const declared = text(jobLocationType).toUpperCase();
  // The structured field is authoritative when present.
  if (declared.includes("TELECOMMUTE")) return true;
  return /\bremote\b|work from home|\bwfh\b|distributed|anywhere/i.test(`${location} ${title}`);
}

/**
 * Pay from schema.org `baseSalary`, which most ATS templates emit.
 *
 * Preferred over reading the description because the employer put it in a
 * structured field: there is no prose to misread, and no chance of picking up
 * an equity line or a funding round by accident.
 */
export function salaryFromLd(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const node = rec(value);
  if (node.value !== undefined && (!node.value || typeof node.value !== "object")) return null;
  const amount = rec(node.value ?? node);

  const currency = symbolFor(text(node.currency) || text(amount.currency) || "USD");
  const unit = unitSuffix(text(amount.unitText));

  const min = Number(amount.minValue);
  const max = Number(amount.maxValue);
  if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max > 0) {
    return `${currency}${min.toLocaleString()} - ${currency}${max.toLocaleString()}${unit}`;
  }

  const single = Number(amount.value);
  // A lone figure is only pay when it is plausibly pay-sized; schema.org
  // templates emit 0 and 1 as placeholders more often than you would hope.
  if (Number.isFinite(single) && single >= 1000) {
    return `${currency}${single.toLocaleString()}${unit}`;
  }
  return null;
}

function symbolFor(currency: string): string {
  const known: Record<string, string> = { USD: "$", CAD: "CA$", AUD: "A$", EUR: "\u20ac", GBP: "\u00a3" };
  return known[currency.toUpperCase()] ?? `${currency.toUpperCase()} `;
}

function unitSuffix(unitText: string): string {
  const unit = unitText.toUpperCase();
  if (unit === "HOUR") return "/hr";
  if (unit === "DAY") return "/day";
  if (unit === "WEEK") return "/wk";
  if (unit === "MONTH") return "/mo";
  return "";
}

/** What we know from the search hit alone, when the page tells us nothing. */
export function fallback(hit: RawHit): EnrichedFields {
  return {
    title: cleanTitle(hit.title),
    company: companyFromHost(hit.url),
    location: "",
    posted_at: null,
    freshness_confidence: "low",
    apply_url: hit.url,
    snippet: hit.snippet,
    source: sourceForUrl(hit.url),
  };
}

/** `boards.greenhouse.io/acme/...` and `acme.workable.com/...` both give "acme". */
export function companyFromHost(url: string): string {
  try {
    const parsed = new URL(url);
    const labels = parsed.hostname.replace(/^www\./, "").split(".");
    const generic = new Set([
      "boards",
      "job-boards",
      "jobs",
      "careers",
      "apply",
      "hire",
      "my",
      "recruiting",
      "talent",
      "people",
    ]);
    const candidate = labels.find((label) => !generic.has(label)) ?? labels[0];
    if (generic.has(labels[0]) && labels.length > 2) {
      const path = parsed.pathname.split("/").filter(Boolean)[0];
      if (path && !/^\d+$/.test(path)) return path.replace(/[-_]/g, " ");
    }
    return candidate.replace(/[-_]/g, " ");
  } catch {
    return "";
  }
}
