import { httpFetch } from "../core/http.js";
import { sourceForUrl } from "../core/sources.js";
import { cleanTitle } from "../core/normalize.js";
import type { RawHit } from "../core/types.js";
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
    remote: /remote/i.test(`${ld?.jobLocationType ?? ""} ${locationText(ld?.jobLocation)} ${hit.title}`),
    closed: expired,
  };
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
