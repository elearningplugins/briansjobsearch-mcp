import { plainText, smartRecruitersWorkplace } from "../core/expandBoards.js";
import { httpFetch } from "../core/http.js";
import { rec, text } from "../core/json.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** jobs.smartrecruiters.com/<company>/<posting-id>[-<slug>] */
export function parseSmartRecruitersUrl(url: string): { company: string; id: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== "jobs.smartrecruiters.com") return null;
    const [company, posting] = parsed.pathname.split("/").filter(Boolean);
    const id = posting?.match(/^(\d{6,})(?:-|$)/)?.[1];
    return company && id ? { company: decodeURIComponent(company), id } : null;
  } catch {
    return null;
  }
}

/** The posting page carries no usable date, but the platform's posting API states releasedDate and the full location. */
export async function enrichSmartRecruiters(url: string): Promise<EnrichedFields | null> {
  const ref = parseSmartRecruitersUrl(url);
  if (!ref) return null;

  let response;
  try {
    response = await httpFetch(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(ref.company)}/postings/${ref.id}`,
      { timeoutMs: 12_000, retries: 1 },
    );
  } catch {
    // The posting page is a separate host that may still answer, so a refused API costs the date and not the job.
    return null;
  }
  const closed = (reason: "gone" | "delisted", detail: string): EnrichedFields => ({
    title: "",
    company: ref.company,
    location: "",
    posted_at: null,
    freshness_confidence: "low",
    apply_url: url,
    snippet: "",
    source: "smartrecruiters",
    closed: reason,
    closedDetail: detail,
  });
  if (response.status === 404) return closed("gone", "SmartRecruiters answers 404 for this posting");
  if (!response.ok) return null;

  const posting = rec(await response.json());
  const title = text(posting.name);
  if (!title) return null;
  if (posting.active === false) return closed("delisted", "SmartRecruiters marks this posting inactive");

  const place = rec(posting.location) as Parameters<typeof smartRecruitersWorkplace>[0];
  const released = new Date(text(posting.releasedDate));
  const posted = Number.isNaN(released.getTime()) ? null : released.toISOString();
  const workplace = smartRecruitersWorkplace(place);
  const sections = rec(rec(posting.jobAd).sections);
  const body = Object.values(sections)
    .map((section) => `${text(rec(section).title)} ${text(rec(section).text)}`)
    .join(" ");
  return {
    title,
    company: text(rec(posting.company).name) || ref.company,
    location: [place?.city, place?.region, place?.country].filter(Boolean).join(", "),
    posted_at: posted,
    freshness_confidence: posted ? "high" : "low",
    apply_url: url,
    snippet: plainText(text(rec(sections.jobDescription).text)).slice(0, 400),
    source: "smartrecruiters",
    salary: extractSalary(plainText(body)) || null,
    workplace,
    remote: workplace === "remote",
  };
}
