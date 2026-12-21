import { isoDate } from "../core/isoDate.js";
import { httpFetch } from "../core/http.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import type { EnrichedFields } from "./types.js";

/** jobs.lever.co/<company>/<posting-id> */
export function parseLeverUrl(url: string): { company: string; id: string } | null {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)lever\.co$/.test(parsed.hostname)) return null;
    const [company, id] = parsed.pathname.split("/").filter(Boolean);
    if (!company || !id) return null;
    return { company, id };
  } catch {
    return null;
  }
}

interface LeverPosting {
  id?: string;
  text?: string;
  createdAt?: number;
  hostedUrl?: string;
  applyUrl?: string;
  descriptionPlain?: string;
  workplaceType?: string;
  categories?: { location?: string; allLocations?: string[] };
}

/** The API instance that serves a Lever link: the EU one for jobs.eu.lever.co, the global one otherwise. */
export function leverApiHost(url: string): string {
  try {
    return /(^|\.)eu\.lever\.co$/i.test(new URL(url).hostname) ? "api.eu.lever.co" : "api.lever.co";
  } catch {
    return "api.lever.co";
  }
}

/** Lever's public postings feed carries `createdAt` in epoch milliseconds. */
export async function enrichLever(url: string): Promise<EnrichedFields | null> {
  const ref = parseLeverUrl(url);
  if (!ref) return null;

  // Lever runs EU customers on a separate API instance, and the global one answers 404 for their postings, which read as closed.
  const api = leverApiHost(url);
  const response = await httpFetch(
    `https://${api}/v0/postings/${encodeURIComponent(ref.company)}/${encodeURIComponent(ref.id)}?mode=json`,
    { timeoutMs: 12_000, retries: 1 },
  );
  // Lever answers 404 for a posting that has been closed or removed.
  if (response.status === 404) {
    return closedPosting(url, ref.company);
  }
  if (!response.ok) return null;

  const posting = (await response.json()) as LeverPosting;
  if (!posting.text) return null;

  const location = posting.categories?.location ?? posting.categories?.allLocations?.[0] ?? "";
  const workplace = classifyWorkplace(posting.workplaceType, location);
  return {
    title: posting.text,
    company: ref.company.replace(/[-_]/g, " "),
    location,
    posted_at: isoDate(posting.createdAt),
    freshness_confidence: posting.createdAt ? "high" : "low",
    apply_url: posting.hostedUrl ?? posting.applyUrl ?? url,
    snippet: (posting.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
    source: "lever",
    workplace,
    remote: remoteForWorkplace(workplace, /remote/i.test(`${posting.workplaceType ?? ""} ${location}`)),
  };
}

function closedPosting(url: string, company: string): EnrichedFields {
  return {
    title: "",
    company,
    location: "",
    posted_at: null,
    freshness_confidence: "low",
    apply_url: url,
    snippet: "",
    source: "lever",
    closed: "gone",
    closedDetail: "Lever answers 404 for a posting that has been closed or removed",
  };
}
