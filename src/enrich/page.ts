import { httpFetch } from "../core/http.js";
import { sourceForUrl } from "../core/sources.js";
import { cleanTitle } from "../core/normalize.js";
import type { RawHit } from "../core/types.js";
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
  const haystack = text.toLowerCase();
  return CLOSED_MARKERS.some((marker) => haystack.includes(marker));
}

interface JsonLdJobPosting {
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
}

/** Pulls the schema.org JobPosting block Google requires of most ATS pages. */
export function parseJobPostingJsonLd(html: string): JsonLdJobPosting | null {
  const blocks = html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  const found: JsonLdJobPosting[] = [];
  for (const block of blocks) {
    try {
      collectNodes(JSON.parse(block[1].trim()), found);
    } catch {
      // A malformed block is common; skip it rather than failing the page.
    }
  }
  return found[0] ?? null;
}

function locationText(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(locationText).filter(Boolean).join("; ");
  const node = value as Record<string, any>;
  const address = node.address ?? node;
  return [address.addressLocality, address.addressRegion, address.addressCountry]
    .filter((part) => typeof part === "string")
    .join(", ");
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function metaContent(html: string, property: string): string | null {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
    "i",
  );
  return html.match(re)?.[1] ?? null;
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
  });
  if (response.status === 404 || response.status === 410) {
    return { ...fallback(hit), closed: true };
  }
  if (!response.ok) return null;

  const html = (await response.text()).slice(0, 400_000);
  const ld = parseJobPostingJsonLd(html);
  const bodyText = stripTags(html);

  if (looksClosed(bodyText.slice(0, 8000))) {
    return { ...fallback(hit), closed: true };
  }

  const expired = ld?.validThrough ? new Date(ld.validThrough).getTime() < Date.now() : false;
  const org =
    typeof ld?.hiringOrganization === "string"
      ? ld.hiringOrganization
      : ld?.hiringOrganization?.name;

  const posted = ld?.datePosted ? new Date(ld.datePosted) : null;
  const postedValid = posted && !Number.isNaN(posted.getTime()) ? posted : null;

  return {
    title: cleanTitle(ld?.title ?? metaContent(html, "og:title") ?? hit.title),
    company: org ?? metaContent(html, "og:site_name") ?? companyFromHost(hit.url),
    location: locationText(ld?.jobLocation),
    posted_at: postedValid ? postedValid.toISOString() : null,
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
    remote: isRemote(ld?.jobLocationType, locationText(ld?.jobLocation), hit.title),
    closed: expired,
  };
}

/** Whether a posting is remote, in the several vocabularies used to say so. */
export function isRemote(jobLocationType: unknown, location: string, title: string): boolean {
  const declared = String(jobLocationType ?? "").toUpperCase();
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
  const node = value as Record<string, any>;
  const amount = node.value ?? node;
  if (!amount || typeof amount !== "object") return null;

  const currency = symbolFor(String(node.currency ?? amount.currency ?? "USD"));
  const unit = unitSuffix(String(amount.unitText ?? ""));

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
    const generic = new Set(["boards", "job-boards", "jobs", "careers", "apply", "hire", "my", "recruiting", "talent", "people"]);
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
