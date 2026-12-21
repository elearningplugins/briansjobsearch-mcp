import { isDayOnly, isoDate } from "../core/isoDate.js";
import { httpFetch } from "../core/http.js";
import { classifyWorkplace, remoteForWorkplace } from "../core/location.js";
import { extractSalary } from "./salary.js";
import type { EnrichedFields } from "./types.js";

/** jobs.ashbyhq.com/<board>/<uuid> */
export function parseAshbyUrl(url: string): { board: string; id: string } | null {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)ashbyhq\.com$/.test(parsed.hostname)) return null;
    // Decoded, so "PAR%20Technology" names the board "PAR Technology" rather than being encoded twice into a 404.
    const parts = parsed.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    const board = parts[0];
    const id = parts.find((p) => /^[0-9a-f-]{36}$/i.test(p));
    if (!board || !id) return null;
    return { board, id };
  } catch {
    return null;
  }
}

interface AshbyJob {
  id?: string;
  title?: string;
  location?: string;
  publishedAt?: string;
  isListed?: boolean;
  isRemote?: boolean;
  workplaceType?: string;
  jobUrl?: string;
  applyUrl?: string;
  descriptionPlain?: string;
  compensation?: { scrapeableCompensationSalarySummary?: string; compensationTierSummary?: string };
}

/** An Ashby posting's pay, from its `compensation` or else its description; shared by board reads and verify_jobs so the two agree. */
export function ashbyPay(job: { compensation?: unknown; descriptionPlain?: unknown }): string | null {
  const compensation = (job.compensation ?? {}) as Record<string, unknown>;
  const summary = compensation.scrapeableCompensationSalarySummary;
  const tiers = compensation.compensationTierSummary;
  return (
    (typeof summary === "string" && summary) ||
    extractSalary(typeof tiers === "string" ? tiers : "") ||
    extractSalary(typeof job.descriptionPlain === "string" ? job.descriptionPlain : "") ||
    null
  );
}

/**
 * Ashby publishes a whole board at once, so one fetch answers every hit from the
 * same company. `publishedAt` is authoritative; `isListed: false` means closed.
 */
export async function enrichAshby(url: string): Promise<EnrichedFields | null> {
  const ref = parseAshbyUrl(url);
  if (!ref) return null;

  // Compensation comes with the board only when asked for; the board read asks, so verification does too.
  const response = await httpFetch(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.board)}?includeCompensation=true`,
    { timeoutMs: 12_000, retries: 1 },
  );
  if (!response.ok) return null;

  const board = (await response.json()) as { jobs?: AshbyJob[] };
  const job = board.jobs?.find((candidate) => candidate.id === ref.id);
  if (!job) {
    // Present on the board API means live; absent means pulled down.
    return {
      title: "",
      company: ref.board,
      location: "",
      posted_at: null,
      freshness_confidence: "low",
      apply_url: url,
      snippet: "",
      source: "ashby",
      closed: "gone",
      closedDetail: "the board API no longer carries this posting",
    };
  }

  const workplace = classifyWorkplace(job.workplaceType, job.location);
  return {
    title: (job.title ?? "").trim(),
    company: ref.board.replace(/[-_]/g, " "),
    location: job.location ?? "",
    // A bare day stays a day at medium confidence, so it can never look fresh to the hour.
    posted_at: isDayOnly(job.publishedAt) ? job.publishedAt!.trim() : isoDate(job.publishedAt),
    freshness_confidence: !job.publishedAt ? "low" : isDayOnly(job.publishedAt) ? "medium" : "high",
    apply_url: job.jobUrl ?? job.applyUrl ?? url,
    snippet: (job.descriptionPlain ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
    salary: ashbyPay(job),
    source: "ashby",
    workplace,
    remote: remoteForWorkplace(workplace, Boolean(job.isRemote)),
    closed: job.isListed === false ? "delisted" : undefined,
    closedDetail: job.isListed === false ? "Ashby marks it isListed: false" : undefined,
  };
}
