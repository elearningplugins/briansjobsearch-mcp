import { companyFromToken, plainText } from "../core/expandBoards.js";
import { httpFetch } from "../core/http.js";
import { rec, records, text } from "../core/json.js";
import { classifyWorkplace } from "../core/location.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** A Dayforce posting page is titled "Apply | Dayforce Jobs" whatever the job, but the data it is drawn from names the job, its day and its place. */
export async function enrichDayforce(url: string): Promise<EnrichedFields | null> {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  const at = segments.findIndex((segment, i) => i >= 2 && /^jobs$/i.test(segment));
  if (at < 0 || !segments[at + 1]) return null;
  const response = await httpFetch(url, {
    headers: { accept: "text/html" },
    timeoutMs: 15_000,
    retries: 1,
    publicOnly: true,
  });
  if (!response.ok) return null;
  const data = (await response.text()).match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) return null;
  let job: Record<string, unknown>;
  try {
    job = rec(rec(rec(JSON.parse(data)).props).pageProps);
    job = rec(job.jobData);
  } catch {
    return null;
  }
  const title = text(job.jobTitle).trim();
  if (!title || String(job.jobPostingId) !== segments[at + 1]) return null;
  const description = plainText(text(rec(job.jobPostingContent).jobDescription));
  const location = records(job.postingLocations)
    .map((place) => text(place.formattedAddress))
    .filter(Boolean)
    .join("; ");
  const day = /^\d{4}-\d{2}-\d{2}(?=T)/.exec(text(job.postingStartTimestampUTC))?.[0] ?? null;
  const ends = Date.parse(text(job.postingExpiryTimestampUTC));
  const workplace = job.hasVirtualLocation === true ? "remote" : classifyWorkplace(null, `${location} ${title}`);
  return {
    title,
    company: companyFromToken(segments[at - 2]!),
    location,
    posted_at: day,
    freshness_confidence: day ? "medium" : "low",
    apply_url: url,
    snippet: description.slice(0, 400),
    source: "dayforce",
    salary: extractSalary(description) ?? null,
    workplace,
    remote: workplace === "remote",
    ...(ends < Date.now() ? { closed: "expired" as const, closedDetail: text(job.postingExpiryTimestampUTC) } : {}),
  };
}
