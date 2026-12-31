import { httpFetch, BlockedError } from "../core/http.js";
import { sourceForUrl } from "../core/sources.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { decodeEntities } from "../core/entities.js";
import { onDomain } from "../core/onDomain.js";
import { cleanTitle, normalizeUrl } from "../core/normalize.js";
import { compareIdentity, postingIdOf } from "../core/postingIdentity.js";
import { isDayOnly } from "../core/isoDate.js";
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

/** Whether one run of plain words holds another as whole words, so "qa engineer" is not found inside "qa engineering". */
function hasWords(text: string, wanted: string): boolean {
  return Boolean(wanted) && ` ${text} `.includes(` ${wanted} `);
}

/** Markup without scripts, styles and comments, whose contents are not evidence of what the page shows. */
export function shownMarkup(html: string): string {
  return (
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      // A script cut off before its closing tag still shows nothing.
      .replace(/<(?:script|style|template)\b[\s\S]*$/i, " ")
  );
}

/** The page's shown text with case and punctuation kept, for reading notices such as "Job not found" from what a visitor sees and never from scripts. */
export function shownText(html: string): string {
  return stripTags(shownMarkup(html));
}

/** The text a reader sees on the page. */
function visibleText(html: string): string {
  return plainWords(
    shownMarkup(html)
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
}

/** Headings of the given levels, as written. */
function tagged(html: string, tags: string): string[] {
  const found = shownMarkup(html).matchAll(new RegExp(`<(${tags})\\b[^>]*>([\\s\\S]*?)</\\1>`, "gi"));
  return [...found].map((m) => decodeEntities(stripTags(m[2]!)));
}

/** What the server calls the page: its title tag and its shared title, as written. */
function pageTitles(html: string): string[] {
  return [...tagged(html, "title"), metaContent(html, "og:title") ?? ""];
}

/** What a page calls itself: its title tag, its shared title and its main headings. */
function pageHeadings(html: string): string[] {
  return [...tagged(html, "h1"), ...pageTitles(html)].map(plainWords).filter(Boolean);
}

/** Whether a title names a page rather than a job: "Careers at Acme", "Apply | Dayforce Jobs" or "Contact Us - Steampunk". */
export function isPageTitle(title: string): boolean {
  const first = plainWords(title.split("|")[0]!);
  return (
    /^(?:careers?|jobs?|apply(?: now)?|job details|(?:current |job )?openings?|open positions|recruitment)(?: (?:at|with) .*)?$/.test(
      first,
    ) || leadsWithSitePage(title)
  );
}

const SITE_PAGE =
  /^(?:contact(?: us)?|about(?: us)?|home(?: ?page)?|welcome|sign (?:in|up)|log ?(?:in|out)|login|register|privacy(?: policy| notice| statement)?|terms(?: of (?:use|service))?|cookie (?:policy|settings|preferences)|site ?map|faqs?|help|search(?: jobs| results)?|job search|(?:page )?not found|404|error|oops|access denied|forbidden|unauthori[sz]ed|(?:under )?maintenance|(?:join (?:our|the) )?talent (?:community|network)|job alerts?|careers?|jobs?|(?:all |current |open )?(?:positions|openings|vacancies))$/;

/** Whether a title's leading part, before any " - " or " | ", names a site page such as "Contact Us" or "Sign In" and not a job. */
function leadsWithSitePage(title: string): boolean {
  return SITE_PAGE.test(plainWords(title.split(/\s[|–—·-]\s|\|/)[0]!));
}

const LISTING_PAGE = /^(?:careers?|jobs?|(?:all |current |open )?(?:positions|openings|vacancies))$/;

/** The page's own content: inside its main element when it has one, without navigation, footers, sidebars or links, which name other pages' jobs as readily as this one's. */
function mainContent(html: string): string {
  const shown = shownMarkup(html).replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, " ");
  const inMain = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(shown)?.[1] ?? shown;
  let content = inMain;
  // Repeated so a nav inside a footer, or a footer inside an aside, is removed whole.
  for (let pass = 0; pass < 3; pass++)
    content = content.replace(/<(nav|footer|aside|a)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1\s*>/gi, " ");
  return content;
}

/** The page's own title when the page is a site page such as "Contact Us - Steampunk" rather than a posting, so its title is never taken for a job; null otherwise. Callers check job markup first. */
export function shellTitle(html: string, wanted?: string): string | null {
  const asked = wanted && !isPageTitle(wanted) ? plainWords(wanted) : "";
  const titled = pageTitles(html)
    .map((t) => t.trim())
    .filter(Boolean);
  // Only a listing title such as "Careers | Acme" lets the job's name in plain text confirm it; under "Contact Us" a page must head its content with the job.
  const strong = titled.some(
    (t) => leadsWithSitePage(t) && !LISTING_PAGE.test(plainWords(t.split(/\s[|–—·-]\s|\|/)[0]!)),
  );
  if (asked) {
    const content = mainContent(html);
    const headed = tagged(content, "h1|h2|h3").some((h) => hasWords(plainWords(h), asked));
    // A page that shows the job asked for in its own content is that job's page, whatever its title says.
    if (headed || (!strong && hasWords(plainWords(stripTags(content)), asked))) return null;
  }
  const main = tagged(mainContent(html), "h1")
    .map((h) => h.trim())
    .filter(Boolean);
  // A heading of its own under a generic "Careers | Acme" title is a posting's page.
  if (!strong && main.some((h) => !leadsWithSitePage(h))) return null;
  return [...titled, ...main].find((t) => leadsWithSitePage(t)) ?? null;
}

const GATE =
  /^(?:please |you must |you need to )?(?:sign|log) ?in\b|^login\b|^(?:create|register) (?:an? |your )?(?:free )?account\b|^authentication required\b|^(?:your )?session (?:has )?(?:expired|timed out)\b|^just a moment\b|^access denied\b|^attention required\b|^(?:security check|captcha)\b|\bare you (?:a )?(?:human|robot)\b|^verify(?:ing)? you are human\b|^checking your browser\b|^pardon our interruption\b/;

/** Whether a page is a sign-in or challenge screen standing where the posting should be, rather than a posting that also offers a sign-in link. */
export function isGatePage(html: string, title?: string): boolean {
  const asked = plainWords(title ?? "");
  // A title that is itself a sign-in prompt came from such a screen, not from a job.
  const wanted = /^(?:sign|log) ?in(?: to\b.*)?$/.test(asked) ? "" : asked;
  // A job can itself be called "Login Support Specialist", but "Sign in to apply for QA Engineer" is still a sign-in screen.
  const gate = (heading: string) => GATE.test(heading) && !(GATE.test(wanted) && heading.startsWith(wanted));
  const names = (heading: string) => hasWords(heading, wanted) && !gate(heading);
  const main = tagged(html, "h1").map(plainWords);
  const lesser = tagged(html, "h2|h3").map(plainWords);
  if ([...main, ...lesser].some(names)) return false;
  if (main.some(gate)) return true;
  const titles = pageTitles(html);
  // "QA Engineer | Sign in" says what the screen is in the part that does not name the job.
  if (titles.some((t) => t.split(/\s[|–—·-]\s/).some((part) => /^(?:(?:sign|log) ?in|login)$/.test(plainWords(part)))))
    return true;
  if (titles.map(plainWords).some(names)) return false;
  return [...titles.map(plainWords), ...lesser].some(gate);
}

/** Whether a page shows this job where a reader or the server's own page title would state it; script contents and sign-in prompts do not count. */
export function showsTitle(html: string, title: string): boolean {
  const wanted = plainWords(title);
  if (!wanted || isPageTitle(title)) return false;
  return [...pageTitles(html).map(plainWords), visibleText(html)].some((shown) => hasWords(shown, wanted));
}

/** A link in a posting's markup as a full address, or null when it is none. */
function statedLink(link: unknown, base: string | undefined): string | null {
  if (typeof link !== "string" || !/^(?:https?:|\/)/i.test(link.trim())) return null;
  try {
    return new URL(decodeEntities(link.trim()), base).href;
  } catch {
    return null;
  }
}

/** The folder and last word-like part of a link's path, ignoring a trailing action such as /apply. */
function slugOf(link: string): { host: string; folder: string; slug: string } {
  const url = new URL(link);
  const segments = url.pathname.split("/").filter(Boolean);
  while (segments.length > 1 && /^(?:apply|application|details?)$/i.test(segments.at(-1)!)) segments.pop();
  const slug = segments.pop() ?? "";
  return {
    host: url.hostname.toLowerCase().replace(/^www\./, ""),
    folder: segments.join("/").toLowerCase(),
    slug: plainWords(slug.replace(/\.[a-z]{3,5}$/i, "").replace(/%[0-9a-f]{2}/gi, " ")),
  };
}

/** Whether two links name different postings: by id where both state one, otherwise by two different title slugs in one folder. */
function namesAnotherPosting(a: string, b: string): boolean {
  if (normalizeUrl(a) === normalizeUrl(b)) return false;
  const ids = compareIdentity(a, b);
  if (ids) return !ids.same && !ids.unrelated;
  // One stating an id and the other not, such as a numbered link beside a title slug, decides nothing.
  if (postingIdOf(a) || postingIdOf(b)) return false;
  const [x, y] = [slugOf(a), slugOf(b)];
  return x.host === y.host && x.folder !== "" && x.folder === y.folder && x.slug !== y.slug;
}

/** Whether a page was reached by a redirect to what its address says is a different posting. */
function movedElsewhere(urls: string[]): boolean {
  return urls.length > 1 && namesAnotherPosting(urls[0]!, urls[1]!);
}

/** The JobPosting describing the page at `urls` (the link asked for and where it landed); null when the page holds none, or when nothing settles which job its markup means. `title` is the job the caller expects there. */
export function parseJobPostingJsonLd(html: string, urls: string[] = [], title?: string): JsonLdJobPosting | null {
  const all = parseJobPostingsJsonLd(html);
  if (!all.length) return null;
  const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)?.[1];
  const own = [...urls];
  // A canonical link to a different posting describes that posting, not this page.
  if (canonical && /^https?:/i.test(canonical)) {
    const link = statedLink(canonical, undefined);
    if (link && !urls.some((url) => namesAnotherPosting(url, link))) own.push(link);
  }
  const titleOf = (node: JsonLdJobPosting) => plainWords(text(node.title));
  const label = (node: JsonLdJobPosting) => `${titleOf(node)}|${text(node.datePosted)}`;
  /** The one posting a set of candidates describes, or null when they differ. */
  const only = (nodes: JsonLdJobPosting[]) => (new Set(nodes.map(label)).size === 1 ? nodes[0]! : null);

  // What the caller or the link itself says the job is called, as far as the page agrees that is what it shows.
  const headings = pageHeadings(html);
  const asked = title && !isPageTitle(title) ? plainWords(title) : "";
  const slugs = own.slice(0, 1).map((url) => slugOf(url).slug);
  const shown = headings.filter(
    (heading) =>
      !isPageTitle(heading) &&
      (hasWords(heading, asked) || hasWords(asked, heading) || slugs.some((slug) => hasWords(slug, heading))),
  );
  const alike = (a: string, b: string) => hasWords(a, b) || hasWords(b, a);
  const moved = movedElsewhere(urls);
  /** Whether a posting's title is unlike the job the page shows, whichever of the two is the longer wording. */
  const contradicts = (node: JsonLdJobPosting) => {
    const name = titleOf(node);
    // After a redirect to another address, only the job asked for may lend its details to the link.
    if (moved) return ![asked, ...slugs].some((other) => alike(other, name));
    if (!name || !shown.length) return false;
    return ![...headings, asked].some((other) => alike(other, name));
  };

  /** What a posting says its own address is; the page it is the main entity of is only a fallback, since a listing can give every posting the same one. */
  const addressOf = (node: JsonLdJobPosting): string | null => {
    const raw = node as Record<string, unknown>;
    const main = raw.mainEntityOfPage;
    return (
      statedLink(raw.url, own[0]) ??
      statedLink(raw["@id"], own[0]) ??
      statedLink(typeof main === "string" ? main : rec(main)["@id"], own[0])
    );
  };
  const mainPageOf = (node: JsonLdJobPosting): string | null => {
    const main = (node as Record<string, unknown>).mainEntityOfPage;
    return statedLink(typeof main === "string" ? main : rec(main)["@id"], own[0]);
  };
  const isPage = (link: string | null) =>
    link !== null && own.some((url) => normalizeUrl(link) === normalizeUrl(url) || compareIdentity(link, url)?.same);

  const exact = all.filter((node) => isPage(addressOf(node)) && !contradicts(node));
  if (exact.length)
    return only(exact) ?? only(exact.filter((node) => headings.some((h) => hasWords(h, titleOf(node)))));

  const open = all.filter((node) => {
    const address = addressOf(node);
    return !contradicts(node) && !(address && own.some((url) => namesAnotherPosting(address, url)));
  });
  const ids = new Set(own.map((url) => postingIdOf(url)).filter(Boolean));
  const tied = open.filter((node) => {
    const identifier = (node as Record<string, unknown>).identifier;
    const value = typeof identifier === "object" ? rec(identifier).value : identifier;
    if ((typeof value === "string" || typeof value === "number") && ids.has(String(value).toLowerCase())) return true;
    return isPage(mainPageOf(node));
  });
  if (tied.length) return only(tied);
  if (open.length === all.length && only(open)) return open[0]!;
  return only(open.filter((node) => headings.some((heading) => hasWords(heading, titleOf(node)))));
}

/** The place a JSON-LD jobLocation names, as "City, Region, Country". */
export function locationText(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(locationText).filter(Boolean).join("; ");
  const node = rec(value);
  const address = rec(node.address ?? node);
  // Only parts with words in them, so a blank region never leaves a bare ", " behind.
  return [address.addressLocality, address.addressRegion, address.addressCountry]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) => part.trim())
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
  // Zoho states the arrangement as a Remote_Job flag, the field the board read uses; without it a remote posting with no place read as onsite.
  const zohoRemote = isZoho && /\\x22Remote_Job\\x22:true/.test(fullHtml);
  const html = fullHtml.slice(0, 400_000);
  const urls = [hit.url, response.url].filter(Boolean);
  const ld = parseJobPostingJsonLd(html, urls, hit.title);
  // A sign-in or challenge screen, a site page such as "Contact Us", or another posting's page says nothing about the job, so its own title and name must not become the job's.
  if (!ld && (isGatePage(html, hit.title) || shellTitle(html, hit.title) || movedElsewhere(urls))) return fallback(hit);
  // Notices come from what a visitor sees, the same text that confirms a posting, so a script's unused message cannot close a live one.
  const marker = closedMarker(shownText(html).slice(0, 8000));
  if (marker) {
    return { ...fallback(hit), closed: "stated-filled", closedDetail: `the page says "${marker}"` };
  }

  const expired = ld?.validThrough ? new Date(ld.validThrough).getTime() < Date.now() : false;
  const org = typeof ld?.hiringOrganization === "string" ? ld.hiringOrganization : ld?.hiringOrganization?.name;

  const posted = zohoOpened ? new Date(zohoOpened) : ld?.datePosted ? statedDate(hit.url, ld.datePosted) : null;
  const postedValid = posted && !Number.isNaN(posted.getTime()) ? posted : null;
  // A page that gives only a day keeps only a day, so no reader is told an hour nobody stated.
  const dayOnly = Boolean(zohoOpened) || isDayOnly(ld?.datePosted);

  const shared = metaContent(html, "og:title");
  // Jobvite's share title is a sentence, "TDS Gift Cards is looking for Senior Software Engineer (Remote).", naming the employer and the role.
  const pitch = shared
    ? /^(.{2,80}?)\s+is\s+(?:looking|hiring)\s+for\s+(?:an?\s+)?(.+?)\.?$/i.exec(decodeEntities(shared))
    : null;
  const named = employerName(hit.url, org && decodeEntities(org), metaContent(html, "og:site_name"), html);
  const company = !org && pitch ? pitch[1]!.trim() : named;
  const ownTitle = pitch ? pitch[2] : shared && !isPageTitle(shared) ? shared : undefined;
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
    : label || zohoRemote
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
    // Markup descriptions are often escaped HTML, so entities are decoded around the tag strip and "We&#38;#39;ve" reads as "We've".
    snippet: (ld?.description ? decodeEntities(stripTags(decodeEntities(ld.description))) : hit.snippet).slice(0, 400),
    source: sourceForUrl(hit.url),
    // Read from the whole posting rather than the snippet, but not from a list of other employers' jobs below it, whose pay is theirs.
    salary: salaryFromLd(ld?.baseSalary) ?? (extractSalary(stripTags(withoutOtherJobs(html))) || null),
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

  if (onDomain(host, "paylocity.com")) {
    // /recruiting/jobs/Details/<id>/<COMPANY>/<Job-Title>
    const index = segments.findIndex((s2) => /^\d+$/.test(s2));
    return index >= 0 && segments[index + 1] ? prettify(segments[index + 1]) : null;
  }
  if (onDomain(host, "rippling.com") || onDomain(host, "rippling-ats.com")) {
    return segments[0] ? prettify(segments[0]) : null;
  }
  if (onDomain(host, "applytojob.com")) return prettify(host.replace(/\.applytojob\.com$/, ""));
  // A Gem page's title is the job alone, so the board's path is the only name it carries.
  if (host === "jobs.gem.com") return segments[0] ? prettify(segments[0]) : null;
  if (onDomain(host, "isolvedhire.com")) return prettify(host.replace(/\.isolvedhire\.com$/, ""));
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

/** A heading that opens a list of other jobs, such as Wellfound's "Similar Jobs", up to the end of the page. */
const OTHER_JOBS =
  /<h[1-6][^>]*>\s*(?:similar|related|other|more|recommended)\s+(?:jobs|roles|positions|openings|opportunities)\b[\s\S]*$/i;

/** The page without its list of other jobs, whose pay belongs to them. */
export function withoutOtherJobs(html: string): string {
  return html.replace(OTHER_JOBS, "");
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
    return `${currency}${min.toLocaleString("en-US")} - ${currency}${max.toLocaleString("en-US")}${unit}`;
  }

  const single = Number(amount.value);
  // A lone figure is only pay when it is plausibly pay-sized; schema.org
  // templates emit 0 and 1 as placeholders more often than you would hope.
  if (Number.isFinite(single) && single >= 1000) {
    return `${currency}${single.toLocaleString("en-US")}${unit}`;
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

const SHARED_EMPLOYER_HOSTS = new Set(["workforcenow.adp.com", "myjobs.adp.com"]);

/** `boards.greenhouse.io/acme/...` and `acme.workable.com/...` both give "acme". */
export function companyFromHost(url: string): string {
  try {
    const parsed = new URL(url);
    // Hosts every employer on the platform shares name the platform, not the employer, so they give no name rather than a wrong one.
    if (SHARED_EMPLOYER_HOSTS.has(parsed.hostname.toLowerCase())) return "";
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
