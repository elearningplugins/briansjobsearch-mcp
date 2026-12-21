import { companyFromToken } from "../core/expandBoards.js";
import { BlockedError, httpFetch } from "../core/http.js";
import { isoDate } from "../core/isoDate.js";
import { rec, text } from "../core/json.js";
import { classifyWorkplace } from "../core/location.js";
import { parseWorkable, snippetFrom, workablePay } from "../core/vendorSearch.js";
import { metaContent } from "./page.js";
import type { EnrichedFields } from "./types.js";

const closed = (url: string, reason: "gone" | "delisted", detail: string): EnrichedFields => ({
  title: "",
  company: "",
  location: "",
  posted_at: null,
  freshness_confidence: "low",
  apply_url: url,
  snippet: "",
  source: "workable",
  closed: reason,
  closedDetail: detail,
});

const GONE = "Workable answers 404 for this posting";

/** Workable's record for one posting, "gone" for a 404, or null when it could not be read, since the posting page may still answer. */
async function record(url: string): Promise<Record<string, unknown> | "gone" | null> {
  try {
    const response = await httpFetch(url, { timeoutMs: 12_000, retries: 1 });
    if (response.status === 404) return "gone";
    return response.ok ? rec(await response.json()) : null;
  } catch {
    return null;
  }
}

/** A posting's page marks hybrid jobs as remote and omits places and dates, but the record behind it states them all. */
export async function enrichWorkable(url: string): Promise<EnrichedFields | null> {
  const { hostname, pathname } = new URL(url);
  const host = hostname.toLowerCase();
  const view = host === "jobs.workable.com" && pathname.match(/^\/view\/([A-Za-z0-9]+)(?:\/|$)/)?.[1];
  if (view) {
    const posting = await record(`https://jobs.workable.com/api/v1/jobs/${view}`);
    if (posting === "gone") return closed(url, "gone", GONE);
    if (!posting) return null;
    const ended = delisted(url, posting);
    if (ended) return ended;
    const [job] = parseWorkable({ jobs: [posting] }).jobs;
    return job ? { ...job, apply_url: url } : null;
  }
  return host === "apply.workable.com" && /\/j\/[A-Za-z0-9]+/.test(pathname) ? enrichBoardPosting(url) : null;
}

function delisted(url: string, posting: Record<string, unknown>): EnrichedFields | null {
  const state = text(posting.state);
  return state && state !== "published" ? closed(url, "delisted", `Workable marks this posting ${state}`) : null;
}

/** apply.workable.com/j/<code> names no employer, so the page it redirects to supplies the account its record is kept under. */
async function enrichBoardPosting(url: string): Promise<EnrichedFields | null> {
  const page = await httpFetch(url, {
    headers: { accept: "text/html" },
    timeoutMs: 15_000,
    retries: 1,
    publicOnly: true,
  });
  if (page.status === 401 || page.status === 403) throw new BlockedError(url, page.status);
  const landed = new URL(page.url || url).pathname;
  if (page.status === 404 || page.status === 410 || /^\/oops\/?$/.test(landed)) {
    return closed(url, "gone", "Workable no longer has this posting");
  }
  const [, account, code] = landed.match(/^\/([^/]+)\/j\/([A-Za-z0-9]+)/) ?? [];
  if (!page.ok || !account || !code) return null;

  const posting = await record(`https://apply.workable.com/api/v2/accounts/${account}/jobs/${code}`);
  if (posting === "gone") return closed(url, "gone", GONE);
  if (!posting) return null;
  const ended = delisted(url, posting);
  if (ended) return ended;
  const title = text(posting.title).trim();
  if (!title) return null;

  // The page titles itself "<job> - <employer>", which is the only place the employer's own spelling appears.
  const heading = metaContent((await page.text()).slice(0, 100_000), "og:title") ?? "";
  const named = heading.startsWith(`${title} - `) ? heading.slice(title.length + 3).trim() : "";
  const place = rec(posting.location);
  const location = [place.city, place.region, place.country].map(text).filter(Boolean).join(", ");
  // `published` is a calendar day written as midnight, so it is kept as the day it is and never read as a timestamp.
  const stamp = isoDate(posting.published);
  const posted = stamp?.endsWith("T00:00:00.000Z") ? stamp.slice(0, 10) : stamp;
  const workplace = classifyWorkplace(text(posting.workplace), `${location} ${title}`);
  return {
    title,
    company: named || companyFromToken(decodeURIComponent(account)),
    location,
    posted_at: posted,
    // `published` is a calendar day written as midnight.
    freshness_confidence: posted ? "medium" : "low",
    apply_url: url,
    snippet: snippetFrom(posting.description),
    source: "workable",
    salary: workablePay(posting, [posting.description, posting.requirements, posting.benefits]),
    workplace,
    remote: workplace ? workplace === "remote" : posting.remote === true,
  };
}
