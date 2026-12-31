/**
 * Zoho Recruit Careers-page helpers shared by expand_boards and resolveBoard.
 * Kept out of expandBoards.ts so name-resolve can import them without a cycle.
 */
import { type JsonRecord, records } from "./json.js";
import { assertBoardHost } from "./safeUrl.js";

/** Zoho's data centres, longest first so ".com.au" is not read as ".com"; ".com" stays unqualified in a token. */
export const ZOHO_REGIONS = ["com.au", "com", "eu", "in"] as const;

/** Splits "acme:in" into its subdomain and region, defaulting to .com. */
export function splitZohoToken(token: string): [string, string] {
  const at = token.lastIndexOf(":");
  if (at < 0) return [token, "com"];
  const region = token.slice(at + 1);
  return (ZOHO_REGIONS as readonly string[]).includes(region) ? [token.slice(0, at), region] : [token, "com"];
}

/** The host a token names: "acme" is .com, "acme:in" the Indian data centre, and "careers.facctum.com" a whole host. */
export function zohoHost(token: string): string {
  const [sub, region] = splitZohoToken(token);
  if (sub.includes(".")) return sub;
  return `${sub}.zohorecruit.${region}`;
}

/** Zoho's own career-site domains, which a token's subdomain always stays inside. */
export const ZOHO_OWN_DOMAIN = new RegExp(
  `\\.zohorecruit\\.(?:${ZOHO_REGIONS.map((r) => r.replace(".", "\\.")).join("|")})$`,
  "i",
);

/** Checks a Zoho host before anything is asked of it: a custom domain a token names must resolve publicly. */
export function assertZohoHost(host: string): Promise<void> {
  return assertBoardHost(host, ZOHO_OWN_DOMAIN);
}

/**
 * Decode the HTML-entity JSON Zoho embeds in hidden Careers inputs.
 * `&amp;` is decoded *last*: doing it first would turn a literal `&amp;lt;`
 * in a job title into `<`, one decode too many.
 */
export function decodeZohoEmbeddedJson<T = unknown>(encoded: string): T | null {
  try {
    return JSON.parse(decodeZohoEntities(encoded)) as T;
  } catch {
    return null;
  }
}

/** The entity set Zoho uses in these attributes, decoded in a safe order. */
function decodeZohoEntities(text: string): string {
  return text
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Pull the open-roles array from a Zoho Careers HTML page.
 *
 * Anchored on the `id="jobs"` attribute, never on a key inside the payload:
 * Zoho does not fix key order, and `Client_Name` in particular only exists on
 * staffing-agency accounts. Zoho's own `zylker` demo portal leads with
 * `Remote_Job`, so a payload-first anchor silently returns zero roles for a
 * portal that has openings.
 */
export function parseZohoJobsList(html: string): JsonRecord[] {
  const match = html.match(/value="(\[[^"]*)"\s+id=["']jobs["']/) || html.match(/id=["']jobs["']\s+value="(\[[^"]*)"/);
  if (!match) return [];
  return records(decodeZohoEmbeddedJson<unknown>(match[1]));
}

/**
 * Careers list rows that are open on the public site.
 * `Publish: false` is unpublished; a missing `id` cannot build an apply URL.
 */
export function zohoPublishedJobs(list: JsonRecord[]): JsonRecord[] {
  return list.filter((job) => job?.Publish !== false && Boolean(job?.id));
}

/**
 * A copy of `value` that holds no reference to the document it came from.
 *
 * `match()` returns capture groups as SlicedStrings: V8 does not copy the
 * characters, it points into the subject. A company name cut from a Zoho
 * careers page therefore keeps the whole page alive — and that one string
 * becomes the `company` field of every posting on the board, so the page is
 * pinned for as long as any posting from it is held. Measured on 60 Zoho
 * boards: 30.1MB retained in 9 HTML documents, each around 3.5MB, still
 * present after the postings cache had been cleared.
 *
 * Same fix, and the same reason, as the board cache's `flatten`: copy through
 * a Buffer so the parent can go. utf16le rather than utf8 because a lone
 * surrogate in scraped markup has to survive being copied.
 */
function detach(value: string): string {
  // Below V8's SlicedString threshold there is no parent to let go of.
  return value.length < 13 ? value : Buffer.from(value, "utf16le").toString("utf16le");
}

/** `og:site_name` sits in the page head, about 13KB in, so it can be read without the 1.7MB behind it. */
export const ZOHO_SITE_NAME = /property="og:site_name"\s+content="([^"]+)"/i;

/** The name a portal states about itself (`company_name`, then `og:site_name`), or "" when it states none. */
export function zohoStatedName(html: string): string {
  // Non-greedy until the closing &#34; so values may contain &amp; / &lt; / &#39;.
  const embedded = html.match(/&#34;company_name&#34;:&#34;(.*?)&#34;/);
  if (embedded?.[1]) return detach(decodeZohoEntities(embedded[1]).trim());
  const og = html.match(ZOHO_SITE_NAME);
  if (og?.[1]) return detach(decodeZohoEntities(og[1]).trim());
  return "";
}

/** Employer name from Careers HTML, or one made from the token when the portal states none. */
export function parseZohoCompanyName(html: string, fallbackToken: string): string {
  const stated = zohoStatedName(html);
  if (stated) return stated;
  return fallbackToken
    .replace(/[-_]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => (word.length > 3 && word === word.toLowerCase() ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

export function zohoTitleSlug(title: string): string {
  return title
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** True when the HTML looks like a Zoho public Careers portal. */
export function isZohoCareersPortal(html: string): boolean {
  return /\bid=["']jobs["']/.test(html);
}

/** One string field from the record a Zoho detail page embeds in a JS string, with its escapes undone. */
export function parseZohoField(html: string, field: string): string {
  const raw = html.match(new RegExp(`\\\\x22${field}\\\\x22:\\\\x22(.{0,300}?)\\\\x22`))?.[1] ?? "";
  return raw
    .replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, (_, x?: string, u?: string) =>
      String.fromCharCode(parseInt((x ?? u)!, 16)),
    )
    .replace(/\\(.)/g, "$1")
    .trim();
}

/** A Zoho `Date_Opened` as midnight UTC of that day, or null unless it is a YYYY-MM-DD day some calendar holds; shared by list rows and detail pages so both reject a February 30. */
export function zohoDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`;
  const date = new Date(iso);
  // Date rolls an impossible day into the next month, so the day must read back unchanged.
  return !Number.isNaN(date.getTime()) && date.toISOString() === iso ? iso : null;
}

/** `Date_Opened` from a Zoho detail page, which embeds it in a JS string with `\x22` escapes, so a JSON parse of the page fails; the hyphens may or may not be escaped. */
export function parseZohoDateOpened(html: string): string | null {
  const escaped = html.match(/Date_Opened\\x22:\\x22(\d{4})\\?-(\d{2})\\?-(\d{2})\\x22/);
  if (escaped) return zohoDay(`${escaped[1]}-${escaped[2]}-${escaped[3]}`);
  const plain = html.match(/"Date_Opened"\s*:\s*"(\d{4}-\d{2}-\d{2})"/);
  if (plain) return zohoDay(plain[1]);
  return null;
}
