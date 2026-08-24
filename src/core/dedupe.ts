import { getSource } from "./sources.js";
import { fuzzyKey, normalizeUrl } from "./normalize.js";
import type { Job } from "./types.js";

/**
 * Higher wins when two records describe the same posting. First-party ATS pages
 * outrank generic careers pages, which outrank aggregator reposts.
 */
export function authority(job: Job): number {
  const source = getSource(job.source);
  if (!source) return job.source === "web" ? 1 : 2;
  if (source.aggregator) return 0;
  if (source.domains.length === 0) return 2; // careers-pages, jobs-subdomain, other-pages
  if (source.structured) return 4;
  return 3;
}

/** Ties break toward the record that carries a real timestamp, then a longer snippet. */
function better(candidate: Job, incumbent: Job): boolean {
  const byAuthority = authority(candidate) - authority(incumbent);
  if (byAuthority !== 0) return byAuthority > 0;
  const confidence = { high: 2, medium: 1, low: 0 } as const;
  const byConfidence =
    confidence[candidate.freshness_confidence] - confidence[incumbent.freshness_confidence];
  if (byConfidence !== 0) return byConfidence > 0;
  return candidate.snippet.length > incumbent.snippet.length;
}

/**
 * Two passes: exact normalized apply URL, then fuzzy company+title. The fuzzy
 * pass is what collapses the same posting reached through an ATS URL and
 * through the company's own careers-page mirror.
 */
export function dedupe(jobs: Job[]): Job[] {
  const byUrl = new Map<string, Job>();
  for (const job of jobs) {
    const key = normalizeUrl(job.apply_url);
    const existing = byUrl.get(key);
    if (!existing || better(job, existing)) byUrl.set(key, job);
  }

  const byPosting = new Map<string, Job>();
  for (const job of byUrl.values()) {
    // Without both fields a fuzzy key would collapse unrelated postings.
    if (!job.company || !job.title) {
      byPosting.set(`url:${normalizeUrl(job.apply_url)}`, job);
      continue;
    }
    const key = fuzzyKey(job.company, job.title, job.location);
    const existing = byPosting.get(key);
    if (!existing || better(job, existing)) byPosting.set(key, job);
  }

  return [...byPosting.values()];
}
