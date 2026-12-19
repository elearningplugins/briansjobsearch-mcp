/** UltiPro's posting page: the job sits in a script call, and a posting that is gone still answers HTTP 200 with the page's shell. */
import { isRecord, rec, records, text, type JsonRecord } from "./json.js";

const CALL = "CandidateOpportunityDetail(";

/** Whether the URL is one UltiPro posting's own page. */
export function isUltiproPosting(raw: string): boolean {
  try {
    const url = new URL(raw);
    return /(^|\.)ultipro\.(?:com|ca)$/i.test(url.hostname) && /\/JobBoard\/[^/]+\/Opportunity/i.test(url.pathname);
  } catch {
    return false;
  }
}

/** The JSON object that starts at `from`, found by matching braces outside strings. */
function objectAt(source: string, from: number): JsonRecord | null {
  let depth = 0;
  let quoted = false;
  for (let at = from; at < source.length; at++) {
    const char = source[at];
    if (quoted) {
      if (char === "\\") at++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        const value: unknown = JSON.parse(source.slice(from, at + 1));
        return isRecord(value) ? value : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** What an UltiPro posting page says: the job, that it is gone, or nothing this version can read. */
export function readUltiproPage(html: string): { job: JsonRecord } | "gone" | "unreadable" {
  const at = html.indexOf(CALL);
  if (at >= 0) {
    const job = objectAt(html, at + CALL.length);
    if (!job || !text(job.Title)) return "unreadable";
    return job.OpportunityIsClosed === true ? "gone" : { job };
  }
  // The shell links to its own board; a challenge or an error page does not, and proves nothing.
  return /\/JobBoard\/[0-9a-f-]{36}/i.test(html) ? "gone" : "unreadable";
}

/** The places a posting names: its stated description, else its city and state, else the location's own name. */
export function ultiproLocation(locations: unknown): string {
  return records(locations)
    .map((place) => {
      const address = rec(place.Address);
      const city = [text(address.City), text(rec(address.State).Code) || text(rec(address.State).Name)];
      return (
        text(place.LocalizedDescription) || (city[0] && city.filter(Boolean).join(", ")) || text(place.LocalizedName)
      );
    })
    .filter(Boolean)
    .join("; ");
}
