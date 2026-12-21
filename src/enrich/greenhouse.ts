import { plainText } from "../core/entities.js";
import { isoDate } from "../core/isoDate.js";
import { httpFetch } from "../core/http.js";
import { extractSalary } from "./salary.js";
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

/** The Greenhouse job id an employer's own page carries as ?gh_jid=, or null. */
export function employerGreenhouseId(url: string): string | null {
  try {
    const jid = new URL(url).searchParams.get("gh_jid");
    return jid && /^\d+$/.test(jid) ? jid : null;
  } catch {
    return null;
  }
}

/** The board a bare Greenhouse job id belongs to: Greenhouse's own embed link redirects to a URL naming it as `for=`. */
async function greenhouseBoardFor(id: string): Promise<string | null> {
  const response = await httpFetch(`https://boards.greenhouse.io/embed/job_app?token=${id}`, {
    timeoutMs: 12_000,
    retries: 0,
  });
  await response.body?.cancel().catch(() => undefined);
  try {
    return new URL(response.url).searchParams.get("for")?.trim() || null;
  } catch {
    return null;
  }
}

/** Greenhouse's public board API carries an authoritative `first_published`. */
export async function enrichGreenhouse(url: string): Promise<EnrichedFields | null> {
  let ref = parseGreenhouseUrl(url);
  // An employer's own careers page carries only the job id, and its markup is the employer's design rather than a posting's, so the board is found from the id and read instead.
  if (!ref) {
    const id = employerGreenhouseId(url);
    const token = id ? await greenhouseBoardFor(id) : null;
    if (!id || !token) return null;
    ref = { token, id };
  }

  const response = await httpFetch(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.token)}/jobs/${ref.id}`,
    { timeoutMs: 12_000, retries: 1 },
  );
  if (!response.ok) return null;

  const job = (await response.json()) as GreenhouseJob;
  if (!job.title) return null;
  // updated_at moves on every edit; reading it as the publish date made a years-old posting look new.
  const posted = job.first_published ?? null;
  // The board read's own text reader, so an escaped "&amp;mdash;" between two figures reads as a range here too.
  const description = plainText(job.content ?? "");

  return {
    title: job.title.trim(),
    company: job.company_name ?? ref.token.replace(/[-_]/g, " "),
    location: job.location?.name ?? "",
    posted_at: isoDate(posted),
    freshness_confidence: posted ? "high" : "low",
    apply_url: job.absolute_url ?? url,
    snippet: description.slice(0, 400),
    // Read from the whole description before the snippet is cut: pay is usually stated at the end.
    salary: extractSalary(description) || null,
    source: "greenhouse",
  };
}
