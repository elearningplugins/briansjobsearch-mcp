import { companyFromToken, plainText } from "../core/expandBoards.js";
import { httpFetch } from "../core/http.js";
import { isoDate } from "../core/isoDate.js";
import { records, text } from "../core/json.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { isUltiproPosting, readUltiproPage, ultiproLocation } from "../core/ultipro.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** Reads a posting from its page's script, dated by the board the link belongs to. */
export async function enrichUltipro(url: string): Promise<EnrichedFields | null> {
  if (!isUltiproPosting(url)) return null;
  const response = await httpFetch(url, {
    headers: { accept: "text/html" },
    timeoutMs: 20_000,
    retries: 1,
    publicOnly: true,
  });
  if (!response.ok) return null;
  const page = readUltiproPage((await response.text()).slice(0, 1_000_000));
  if (page === "unreadable") return null;

  const [tenant = "", , board = ""] = new URL(url).pathname.split("/").filter(Boolean);
  const base = { company: companyFromToken(tenant), apply_url: url, source: "ultipro" };
  if (page === "gone") {
    return {
      ...base,
      title: "",
      location: "",
      posted_at: null,
      freshness_confidence: "low",
      snippet: "",
      closed: "gone",
      closedDetail: "the board no longer shows it",
    };
  }
  const { job } = page;
  const membership = records(job.JobBoardMemberships).find(
    (entry) => text(entry.JobBoardId).toLowerCase() === board.toLowerCase(),
  );
  const posted = isoDate(membership?.ExternalPostedDate) ?? isoDate(job.PostedDate);
  const location = ultiproLocation(job.Locations);
  const body = plainText(text(job.Description));
  const workplace = classifyWorkplace(null, `${location} ${text(job.Title)}`);
  return {
    ...base,
    title: text(job.Title),
    location,
    posted_at: posted,
    freshness_confidence: posted ? "high" : "low",
    snippet: body.slice(0, 400),
    salary: extractSalary(body) || null,
    workplace,
    remote: remoteForWorkplace(workplace, /remote/i.test(location)),
  };
}
