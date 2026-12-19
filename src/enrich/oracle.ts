import { plainText } from "../core/expandBoards.js";
import { httpFetch } from "../core/http.js";
import { list, rec, text } from "../core/json.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { oracleEmployer } from "../core/oracle.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** <host>.oraclecloud.com/hcmUI/CandidateExperience/<lang>/sites/<site>/job/<id> */
export function parseOracleUrl(url: string): { host: string; site: string; id: string } | null {
  try {
    const parsed = new URL(url);
    if (!/\.oraclecloud\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(
      /\/CandidateExperience\/[^/]+\/sites\/([^/]+)\/(?:requisitions\/(?:preview|job)|job)\/([\w-]+)/i,
    );
    return match ? { host: parsed.hostname.toLowerCase(), site: match[1]!, id: match[2]! } : null;
  } catch {
    return null;
  }
}

/** The posting page is an empty app shell, so the date, place and workplace come from the platform's own detail endpoint. */
export async function enrichOracle(url: string): Promise<EnrichedFields | null> {
  const ref = parseOracleUrl(url);
  if (!ref) return null;

  let posting;
  try {
    const response = await httpFetch(
      `https://${ref.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true` +
        `&finder=ById;Id=%22${encodeURIComponent(ref.id)}%22,siteNumber=${encodeURIComponent(ref.site)}`,
      { timeoutMs: 15_000, retries: 1, publicOnly: true },
    );
    if (!response.ok) return null;
    posting = rec(list(rec(await response.json()).items)[0]);
  } catch {
    // The page reader still gets its turn, so a refused endpoint costs detail and not the job.
    return null;
  }
  const title = text(posting.Title);
  // An empty answer is not read as closed: a site code in a different case could give one for a live posting.
  if (!title) return null;

  const started = new Date(text(posting.ExternalPostedStartDate));
  const posted = Number.isNaN(started.getTime()) ? null : started.toISOString();
  const location = text(posting.PrimaryLocation);
  const workplace = classifyWorkplace(`${text(posting.WorkplaceTypeCode)} ${text(posting.WorkplaceType)}`, location);
  const body = plainText(
    ["ExternalDescriptionStr", "ExternalQualificationsStr", "ExternalResponsibilitiesStr", "CorporateDescriptionStr"]
      .map((key) => text(posting[key]))
      .join(" "),
  );
  return {
    title,
    company: await oracleEmployer(ref.host, ref.site),
    location,
    posted_at: posted,
    freshness_confidence: posted ? "high" : "low",
    apply_url: url,
    snippet: plainText(text(posting.ShortDescriptionStr) || body).slice(0, 400),
    source: "oracle",
    salary: extractSalary(body) || null,
    workplace,
    remote: remoteForWorkplace(workplace, /remote/i.test(location)),
  };
}
