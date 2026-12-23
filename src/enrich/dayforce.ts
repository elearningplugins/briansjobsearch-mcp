import { companyFromToken, plainText } from "../core/expandBoards.js";
import { httpFetch } from "../core/http.js";
import { rec, records, text } from "../core/json.js";
import { classifyWorkplace } from "../core/location.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** The posting in a Dayforce page's own data, or null when the page does not hold the one its link names. */
export function readDayforcePage(html: string, url: string): { job: Record<string, unknown>; tenant: string } | null {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  const at = segments.findIndex((segment, i) => i >= 2 && /^jobs$/i.test(segment));
  if (at < 0 || !segments[at + 1]) return null;
  const data = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) return null;
  try {
    const props = rec(rec(rec(JSON.parse(data)).props).pageProps);
    // The apply page holds the same record only among the queries it was drawn from.
    const queried = records(rec(props.dehydratedState).queries).map((query) => rec(rec(query.state).data));
    const job = [rec(props.jobData), ...queried].find(
      (held) => text(held.jobTitle).trim() && String(held.jobPostingId) === segments[at + 1],
    );
    return job ? { job, tenant: segments[at - 2]! } : null;
  } catch {
    return null;
  }
}

/** A Dayforce posting page is titled "Apply | Dayforce Jobs" whatever the job, but the data it is drawn from names the job, its day and its place. */
export async function enrichDayforce(url: string): Promise<EnrichedFields | null> {
  if (!/\/jobs\/[^/]+/i.test(new URL(url).pathname)) return null;
  const response = await httpFetch(url, {
    headers: { accept: "text/html" },
    timeoutMs: 15_000,
    retries: 1,
    publicOnly: true,
  });
  if (!response.ok) return null;
  const page = readDayforcePage(await response.text(), url);
  if (!page) return null;
  const { job, tenant } = page;
  const title = text(job.jobTitle).trim();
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
    company: companyFromToken(tenant),
    location,
    posted_at: day,
    freshness_confidence: day ? "medium" : "low",
    apply_url: url,
    snippet: description.slice(0, 400),
    source: "dayforce",
    salary: extractSalary(description) || null,
    workplace,
    remote: workplace === "remote",
    ...(ends < Date.now() ? { closed: "expired" as const, closedDetail: text(job.postingExpiryTimestampUTC) } : {}),
  };
}
