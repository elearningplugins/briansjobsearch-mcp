import { httpFetch, mapLimit } from "./http.js";
import { looksClosed } from "../enrich/page.js";
import { log } from "../log.js";
import type { Job } from "./types.js";

export interface LivenessVerdict {
  live: boolean;
  reason?: string;
  /** Where the URL actually landed, after redirects. */
  finalUrl?: string;
}

/** Redirected to a board root or a search page: the posting itself is gone. */
function redirectedAway(from: string, to: string): boolean {
  try {
    const a = new URL(from);
    const b = new URL(to);
    if (a.pathname === b.pathname) return false;
    const depth = b.pathname.split("/").filter(Boolean).length;
    return depth <= 1 || /\/(search|jobs|careers|expired|closed)\/?$/i.test(b.pathname);
  } catch {
    return false;
  }
}

/**
 * Confirms a posting is still open. A returned job that 404s is worse than a
 * job we never returned, so anything we cannot confirm is dropped.
 */
export async function checkLiveness(url: string): Promise<LivenessVerdict> {
  try {
    const response = await httpFetch(url, {
      headers: { accept: "text/html" },
      timeoutMs: 12_000,
      retries: 1,
    });

    if (response.status === 404 || response.status === 410) {
      return { live: false, reason: `http ${response.status}` };
    }
    if (response.status === 403 || response.status === 429) {
      // Blocked from checking, not evidence the posting is gone.
      return { live: true, reason: `unverified (http ${response.status})` };
    }
    if (!response.ok) return { live: false, reason: `http ${response.status}` };

    const finalUrl = response.url || url;
    if (redirectedAway(url, finalUrl)) {
      return { live: false, reason: `redirected to ${finalUrl}` };
    }

    const body = (await response.text()).slice(0, 60_000);
    if (looksClosed(body.replace(/<[^>]+>/g, " "))) {
      return { live: false, reason: "page says the posting is closed" };
    }
    return { live: true, finalUrl };
  } catch (error) {
    log.debug("liveness check failed", { url, error: String(error) });
    return { live: false, reason: "unreachable" };
  }
}

export interface LivenessResult {
  live: Job[];
  dead: Array<{ job: Job; reason: string }>;
}

/** Checks a batch with bounded concurrency. */
export async function filterLive(jobs: Job[], concurrency = 6): Promise<LivenessResult> {
  const verdicts = await mapLimit(jobs, concurrency, (job) => checkLiveness(job.apply_url));
  const live: Job[] = [];
  const dead: Array<{ job: Job; reason: string }> = [];

  jobs.forEach((job, index) => {
    const verdict = verdicts[index];
    if (verdict.live) live.push(job);
    else dead.push({ job, reason: verdict.reason ?? "unknown" });
  });

  return { live, dead };
}
