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

/** A posting on the employer's own ATS, where a distinct link means a distinct requisition id rather than a mirror or a repost. */
function firstParty(job: Job): boolean {
  return authority(job) >= 3;
}

/** The winner of a fuzzy merge, carrying every other first-party link in the group so no requisition is lost. */
export function withAlternates(winner: Job, others: Job[]): Job {
  const own = normalizeUrl(winner.apply_url);
  const seen = new Set([own]);
  const alternates: string[] = [];
  const consider = (url: string) => {
    const key = normalizeUrl(url);
    if (seen.has(key)) return;
    seen.add(key);
    alternates.push(url);
  };
  for (const url of winner.alternate_urls ?? []) consider(url);
  for (const other of others) {
    if (other === winner) continue;
    if (firstParty(other) && firstParty(winner)) consider(other.apply_url);
    for (const url of other.alternate_urls ?? []) consider(url);
  }
  const before = winner.alternate_urls ?? [];
  if (alternates.length === before.length && alternates.every((url, i) => url === before[i])) return winner;
  return { ...winner, alternate_urls: alternates };
}

/** Ties break toward the record that carries a real timestamp, then a longer snippet. */
function better(candidate: Job, incumbent: Job): boolean {
  const byAuthority = authority(candidate) - authority(incumbent);
  if (byAuthority !== 0) return byAuthority > 0;
  const confidence = { high: 2, medium: 1, low: 0 } as const;
  const byConfidence = confidence[candidate.freshness_confidence] - confidence[incumbent.freshness_confidence];
  if (byConfidence !== 0) return byConfidence > 0;
  return candidate.snippet.length > incumbent.snippet.length;
}

/**
 * Two passes: exact normalized apply URL, then fuzzy company+title. The fuzzy
 * pass is what collapses the same posting reached through an ATS URL and
 * through the company's own careers-page mirror.
 */
/**
 * One opening repeated across so many places that it cannot be many openings.
 *
 * Location is in the dedupe key on purpose, and rightly: BrainStation ran the
 * same title in London, Toronto and New York and they were three real jobs, so
 * collapsing on company+title alone hid two of them. But the same rule lets a
 * board multiply two roles across every city it recruits in —
 * `lever:bluelightconsulting` carried 715 postings that were two roles repeated
 * once per Latin American city — and those crowd real employers out of any
 * capped answer.
 *
 * Scale is what separates them, so scale is what this asks about. Below the
 * threshold every location survives; above it the role collapses to one row and
 * the caller is told, which keeps the BrainStation case intact without needing
 * to name offending boards one at a time.
 */
export const LOCATION_SPREAD_MAX = 10;

/** Exempts companies the caller named, so asking for one by name shows every location. */
export function collapseLocationSpread(
  jobs: Job[],
  max = LOCATION_SPREAD_MAX,
  namedCompanies: string[] = [],
): { jobs: Job[]; collapsed: number; roles: string[] } {
  const named = namedCompanies.map((name) => fuzzyKey(name, "").split("|")[0]!).filter(Boolean);
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    if (!job.company || !job.title) continue;
    const company = fuzzyKey(job.company, "").split("|")[0]!;
    if (named.some((name) => company === name || company.includes(name) || name.includes(company))) continue;
    const key = fuzzyKey(job.company, job.title);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(job);
  }

  const drop = new Set<Job>();
  const roles: string[] = [];
  for (const group of groups.values()) {
    const places = new Set(group.map((j) => j.location || "")).size;
    if (places <= max) continue;
    // Keep the freshest, so the surviving row is the one worth acting on.
    const keep = [...group].sort((a, b) => Date.parse(b.posted_at ?? "") - Date.parse(a.posted_at ?? ""))[0]!;
    for (const job of group) if (job !== keep) drop.add(job);
    roles.push(`${keep.company} — ${keep.title} (${places} locations)`);
  }

  return { jobs: jobs.filter((j) => !drop.has(j)), collapsed: drop.size, roles };
}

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
    if (!existing) {
      byPosting.set(key, job);
      continue;
    }
    const [winner, loser] = better(job, existing) ? [job, existing] : [existing, job];
    byPosting.set(key, withAlternates(winner, [loser]));
  }

  return [...byPosting.values()];
}
