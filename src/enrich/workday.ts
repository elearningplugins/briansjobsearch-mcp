import { plainText } from "../core/entities.js";
import { httpFetch } from "../core/http.js";
import { classifyWorkplace, countryFromAlpha2, parseLocation, remoteForWorkplace } from "../core/location.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** The JSON detail endpoint behind a Workday posting page: /<locale>/<site>/job/... or /details/... maps to /wday/cxs/<tenant>/<site>/job/... */
export function workdayDetailUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!/\.myworkdayjobs\.com$/i.test(parsed.hostname)) return null;
    const tenant = parsed.hostname.split(".")[0];
    const parts = parsed.pathname.split("/").filter(Boolean);
    const at = parts.findIndex((part) => part === "job" || part === "details");
    if (at < 1 || at === parts.length - 1) return null;
    // A /details/<slug> link names the same posting the JSON serves under /job/<slug>.
    return `${parsed.origin}/wday/cxs/${tenant}/${parts[at - 1]}/job/${parts.slice(at + 1).join("/")}`;
  } catch {
    return null;
  }
}

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** A Workday legal entity without the code some tenants put in front: a US tax id ("95-2563019 First American Trust, F.S.B."), or an entity number when the rest names the tenant ("110 salesforce.com Canada Corporation"), so "100 Thieves" keeps its name. */
export function employerName(name: string, tenant: string): string {
  const taxId = name.replace(/^\d{2}-\d{7}\s+/, "");
  if (taxId !== name) return taxId;
  const coded = name.match(/^\d+\s+(.+)$/);
  const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (coded && squash(coded[1]!).includes(squash(tenant))) return coded[1]!;
  return name || tenant;
}

/** Workday's posting pages are drawn by script and loop through redirects for a client without cookies, so the JSON the page itself loads is read instead, as the board read already does. */
export async function enrichWorkday(url: string): Promise<EnrichedFields | null> {
  const detail = workdayDetailUrl(url);
  if (!detail) return null;
  const response = await httpFetch(detail, { timeoutMs: 15_000, retries: 1, headers: { accept: "application/json" } });
  if (response.status === 404 || response.status === 410) {
    return {
      title: "",
      company: "",
      location: "",
      posted_at: null,
      freshness_confidence: "low",
      apply_url: url,
      snippet: "",
      source: "workday",
      closed: "gone",
      closedDetail: "Workday no longer has this posting",
    };
  }
  if (!response.ok) return null;
  // Anything but JSON leaves the posting to the page reader rather than to nothing.
  let body: Record<string, unknown>;
  try {
    body = rec(await response.json());
  } catch {
    return null;
  }
  const info = rec(body.jobPostingInfo);
  const title = str(info.title);
  if (!title) return null;

  // A calendar day in the tenant's timezone: kept as a day, never later than tomorrow, and never called high confidence.
  const day = str(info.startDate).slice(0, 10);
  const stamp = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  const posted = Number.isFinite(stamp) && stamp <= Date.now() + 36 * 3_600_000 ? day : null;

  let location = str(info.location);
  // The requisition's own country outranks a guess from the place name, as on the board read.
  const named = countryFromAlpha2(str(rec(rec(info.jobRequisitionLocation).country).alpha2Code));
  if (named && location && parseLocation(location).country !== named) location = `${location}, ${named}`;
  const description = plainText(str(info.jobDescription));
  const workplace = classifyWorkplace(str(info.remoteType) || null, `${location} ${title}`);
  const ended = info.posted === false || info.canApply === false;
  return {
    title,
    company: employerName(str(rec(body.hiringOrganization).name), new URL(url).hostname.split(".")[0]!),
    location,
    posted_at: posted,
    freshness_confidence: posted ? "medium" : "low",
    apply_url: url,
    snippet: description.slice(0, 400),
    salary: extractSalary(description) || null,
    source: "workday",
    workplace,
    remote: remoteForWorkplace(workplace, /remote|virtual/i.test(`${location} ${title}`)),
    listed: !ended,
    ...(ended ? { closed: "delisted" as const, closedDetail: "Workday no longer accepts applications for it" } : {}),
  };
}
