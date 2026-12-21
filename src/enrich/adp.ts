import { decodeEntities } from "../core/entities.js";
import { ADP_API, adpPosting, type AdpRequisition } from "../core/expandBoards.js";
import { BlockedError, httpFetch } from "../core/http.js";
import { isDayOnly } from "../core/isoDate.js";
import { classifyWorkplace } from "../core/location.js";
import type { EnrichedFields } from "./types.js";

/** The cid and job id an ADP posting link carries, which name the record behind a page that draws itself with script. */
function adpIds(url: string): { cid: string; jobId: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== "workforcenow.adp.com") return null;
    const cid = parsed.searchParams.get("cid")?.trim();
    const jobId = parsed.searchParams.get("jobId")?.trim();
    return cid && jobId ? { cid, jobId } : null;
  } catch {
    return null;
  }
}

/** Reads an ADP posting from the requisition record its page loads, since the page itself shows nothing without script; null leaves the page reader to try. */
export async function enrichAdp(url: string): Promise<EnrichedFields | null> {
  const ids = adpIds(url);
  if (!ids) return null;
  const response = await httpFetch(
    `${ADP_API}/job-requisitions/${encodeURIComponent(ids.jobId)}?cid=${encodeURIComponent(ids.cid)}`,
    { headers: { accept: "application/json" }, timeoutMs: 15_000, retries: 1 },
  );
  if (response.status === 401 || response.status === 403) throw new BlockedError(url, response.status);
  if (response.status === 404 || response.status === 410) {
    return {
      title: "",
      company: "",
      location: "",
      posted_at: null,
      freshness_confidence: "low",
      apply_url: url,
      snippet: "",
      source: "adp",
      closed: "gone",
      closedDetail: "ADP no longer has this requisition",
    };
  }
  if (!response.ok) return null;
  const record = (await response.json()) as AdpRequisition;
  if (!record?.requisitionTitle?.trim()) return null;
  // A record for another requisition says nothing about this one, so its title, date and liveness are never borrowed.
  if (record.itemID?.trim() !== ids.jobId) return null;

  const posting = adpPosting(record, ids.cid);
  const place = record.requisitionLocations?.[0]?.address;
  const location =
    posting.location ||
    [place?.cityName, place?.countrySubdivisionLevel1?.codeValue].filter((part) => part?.trim()).join(", ");
  const workplace = classifyWorkplace(null, `${location} ${posting.title}`);
  const posted = posting.posted_at && posting.dayResolutionOnly ? posting.posted_at.slice(0, 10) : posting.posted_at;
  return {
    title: posting.title,
    company: posting.company,
    location,
    workplace,
    remote: posting.remote,
    posted_at: posted,
    // A day with no time supports an age in days only.
    freshness_confidence: !posted ? "low" : isDayOnly(posted) ? "medium" : "high",
    apply_url: url,
    snippet: snippetOf(record.requisitionDescription),
    source: "adp",
    salary: posting.salary ?? null,
    listed: true,
  };
}

/** The first words of the requisition's description, as plain text. */
function snippetOf(html: string | undefined): string {
  // ADP sends escaped markup, so entities are decoded both before and after the tags go: "&amp;amp;" reads as "&".
  return decodeEntities(decodeEntities(html ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}
