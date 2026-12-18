import { mapLimit, RateLimitedError } from "../core/http.js";
import { pacerFor } from "../core/pacer.js";
import { cleanTitle, fuzzyKeyOrNull, normalizeUrl } from "../core/normalize.js";
import { SOURCES, sourceForUrl } from "../core/sources.js";
import { companyFromHost } from "../enrich/index.js";
import { log } from "../log.js";
import type { SearchProvider } from "../providers/index.js";
import type { DiscoveryQuery } from "../core/queries.js";

export interface OracleJob {
  apply_url: string;
  company: string;
  title: string;
  source: string;
}

export interface OracleQuery {
  label: string;
  roles: string[];
  location?: string;
  excludeRemote?: boolean;
  freshness_hours?: number;
  /** Restrict the oracle to these source slugs. Defaults to every non-aggregator. */
  sources?: string[];
}

/**
 * Rebuilds the exact query string briansjobsearch.com puts behind each of its
 * per-ATS links: the quoted title, that platform's `site:` clause, the literal
 * word `remote` unless remote is excluded, then the location term. Kept
 * verbatim so the oracle is BJS's own search, not our interpretation of it.
 */
export function bjsQueries(query: OracleQuery): DiscoveryQuery[] {
  const freshnessHours = query.freshness_hours ?? 24;
  const out: DiscoveryQuery[] = [];

  const wanted = query.sources?.length ? new Set(query.sources) : null;

  for (const role of query.roles) {
    for (const source of SOURCES) {
      if (source.aggregator) continue;
      if (wanted && !wanted.has(source.slug)) continue;
      const parts = [`"${role.trim()}"`, source.siteClause];
      if (!query.excludeRemote) parts.push("remote");
      if (query.location) parts.push(query.location);
      for (const term of source.extraTerms ?? []) parts.push(term);
      out.push({ query: parts.join(" "), source: source.slug, role, freshnessHours });
    }
  }
  return out;
}

/**
 * The ground-truth set: everything a person would see by clicking through every
 * link BJS generates for this search. BJS itself only generates search URLs, so
 * "what BJS finds" is exactly the union of those searches' results.
 */
export async function fetchOracleSet(
  query: OracleQuery,
  provider: SearchProvider,
): Promise<{ jobs: OracleJob[]; blockedQueries: number; totalQueries: number }> {
  const queries = bjsQueries(query);
  let blocked = 0;
  const concurrency = provider.concurrency ?? 4;
  const pacer = pacerFor(provider.minIntervalMs);
  let abandoned = false;

  const batches = await mapLimit(queries, concurrency, async (q) => {
    if (abandoned) return [];
    try {
      await pacer.wait();
      return await provider.search(q);
    } catch (error) {
      blocked++;
      if (error instanceof RateLimitedError && !(await pacer.challenged())) abandoned = true;
      log.debug("oracle query failed", { source: q.source, error: String(error) });
      return [];
    }
  });

  const byUrl = new Map<string, OracleJob>();
  for (const hit of batches.flat()) {
    const key = normalizeUrl(hit.url);
    if (byUrl.has(key)) continue;
    byUrl.set(key, {
      apply_url: hit.url,
      company: companyFromHost(hit.url),
      title: cleanTitle(hit.title),
      source: sourceForUrl(hit.url),
    });
  }

  log.info("oracle set", { label: query.label, jobs: byUrl.size, blocked });
  return { jobs: [...byUrl.values()], blockedQueries: blocked, totalQueries: queries.length };
}

/** Matches on normalized apply URL first, then on fuzzy company+title. */
export function matchKeys(job: { apply_url: string; company: string; title: string }): string[] {
  const keys = [`url:${normalizeUrl(job.apply_url)}`];
  const identity = fuzzyKeyOrNull(job.company, job.title);
  if (identity) keys.push(`ct:${identity}`);
  return keys;
}
