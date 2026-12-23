import { isoDate } from "../core/isoDate.js";
import { httpFetch } from "../core/http.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { extractSalary } from "./salary.js";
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
    // Read the way the board read reads it, so verifying a posting never loses the pay its board stated.
    salary: leverPay(posting as Record<string, unknown>),
    source: "lever",
    workplace,
    remote: remoteForWorkplace(workplace, /remote/i.test(`${posting.workplaceType ?? ""} ${location}`)),
  };
}

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** Every part of a Lever posting that can carry pay, as plain text: the Plain fields where filled, the HTML otherwise, and the `lists` sections where "Compensation:" often sits. */
function leverText(posting: Record<string, unknown>): string {
  const either = (plain: unknown, html: unknown) => (asText(plain).trim() ? asText(plain) : asText(html));
  const lists = Array.isArray(posting.lists) ? (posting.lists as Array<Record<string, unknown> | null>) : [];
  return [
    either(posting.descriptionPlain, posting.description),
    either(posting.descriptionBodyPlain, posting.descriptionBody),
    either(posting.additionalPlain, posting.additional),
    either(posting.openingPlain, posting.opening),
    asText(posting.salaryDescriptionPlain),
    ...lists.map((entry) => `${asText(entry?.text)} ${asText(entry?.content)}`),
  ]
    .join(" ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ");
}

/** A Lever posting's pay, from its `salaryRange` or else its text; shared by board reads and verify_jobs so the two agree. */
export function leverPay(posting: Record<string, unknown>): string | null {
  const range = (posting.salaryRange ?? {}) as Record<string, unknown>;
  return leverRange(range) ?? (extractSalary(leverText(posting)) || null);
}

const LEVER_INTERVALS: Record<string, string> = {
  "per-year-salary": "per year",
  "per-month-salary": "per month",
  "per-week-salary": "per week",
  "per-day-wage": "per day",
  "per-hour-wage": "per hour",
  "one-time": "one-time",
};

const LEVER_SYMBOLS: Record<string, string> = { USD: "$", GBP: "\u00a3", EUR: "\u20ac" };

/** Lever's structured range in the currency and period it states: Airalo's UK role is "£72,400 - £108,600 per year", never dollars. */
function leverRange(range: Record<string, unknown>): string | null {
  const figure = (value: unknown) => {
    const amount = Number(value);
    return value !== null && value !== "" && Number.isFinite(amount) && amount > 0 ? amount : null;
  };
  const min = figure(range.min);
  const max = figure(range.max);
  if (min === null && max === null) return null;
  const code = typeof range.currency === "string" ? range.currency.trim().toUpperCase() : "";
  const symbol = LEVER_SYMBOLS[code];
  const money = (amount: number) => `${symbol ?? ""}${amount.toLocaleString("en-US")}`;
  let figures: string;
  if (min !== null && max !== null && max > min) figures = `${money(min)} - ${money(max)}`;
  else if (min === null) figures = `up to ${money(max!)}`;
  else figures = max === min ? money(min) : `from ${money(min)}`;
  const period = typeof range.interval === "string" ? LEVER_INTERVALS[range.interval] : undefined;
  return [figures, !symbol && code ? code : "", period ?? ""].filter(Boolean).join(" ");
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
