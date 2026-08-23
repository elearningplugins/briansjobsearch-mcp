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

export function jobId(applyUrl: string): string {
  return createHash("sha256").update(normalizeUrl(applyUrl)).digest("hex").slice(0, 16);
}

const NOISE_WORDS = /\b(remote|hybrid|onsite|on-site|full[- ]time|part[- ]time|contract|w2|usa?|united states|hiring|apply|job|jobs|career|careers)\b/gi;

/** Loose key for fuzzy company+title matching. Order-insensitive, noise-stripped. */
export function fuzzyKey(company: string, title: string): string {
  return `${slugWords(company)}|${slugWords(title)}`;
}

function slugWords(value: string): string {
  return value
    .toLowerCase()
    .replace(NOISE_WORDS, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join("-");
}

/** Strips the ATS boilerplate search engines put in <title>. */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/\s*[|\-–—]\s*(job|jobs|careers?|hiring|apply now)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}
