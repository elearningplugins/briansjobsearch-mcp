import { httpFetch } from "../core/http.js";
import type { EnrichedFields } from "./types.js";

/** boards/job-boards.greenhouse.io/<token>/jobs/<id>, or an embed with ?gh_jid=<id>. */
export function parseGreenhouseUrl(url: string): { token: string; id: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const jid = parsed.searchParams.get("gh_jid");
  const path = parsed.pathname.match(/^\/(?:embed\/job_app\?|)([^/]+)\/jobs\/(\d+)/);
  if (path) return { token: path[1], id: path[2] };
  if (jid && /greenhouse\.io$/.test(parsed.hostname.replace(/^.*?\./, ""))) {
    const token = parsed.pathname.split("/").filter(Boolean)[0];
    if (token) return { token, id: jid };
  }
  return null;
}

interface GreenhouseJob {
  title?: string;
  company_name?: string;
  absolute_url?: string;
  location?: { name?: string };
  first_published?: string;
  updated_at?: string;
  content?: string;
}

/** Greenhouse's public board API carries an authoritative `first_published`. */
export async function enrichGreenhouse(url: string): Promise<EnrichedFields | null> {
  const ref = parseGreenhouseUrl(url);
  if (!ref) return null;

  const response = await httpFetch(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.token)}/jobs/${ref.id}`,
    { timeoutMs: 12_000, retries: 1 },
  );
  if (!response.ok) return null;

  const job = (await response.json()) as GreenhouseJob;
  if (!job.title) return null;
  const posted = job.first_published ?? job.updated_at ?? null;

  return {
    title: job.title,
    company: job.company_name ?? ref.token.replace(/[-_]/g, " "),
    location: job.location?.name ?? "",
    posted_at: posted ? new Date(posted).toISOString() : null,
    freshness_confidence: posted ? "high" : "low",
    apply_url: job.absolute_url ?? url,
    snippet: textFromHtml(job.content ?? "").slice(0, 400),
    source: "greenhouse",
  };
}

function textFromHtml(html: string): string {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#39;|&quot;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
