import { normalizeSources } from "./sources.js";
import { DEFAULT_SOURCES, getSource, type SourceDef } from "./sources.js";
import type { FindJobsInput } from "./types.js";

export interface DiscoveryQuery {
  /** The engine query string, e.g. `"Product Manager" site:greenhouse.io remote`. */
  query: string;
  source: string;
  role: string;
  /** Freshness window in hours, passed to the provider's own date filter. */
  freshnessHours: number;
}

/** BJS quotes the title verbatim; anything else is appended as loose terms. */
function quoteRole(role: string): string {
  return `"${role.trim()}"`;
}

export function resolveSources(requested?: string[]): SourceDef[] {
  const named = normalizeSources(requested);
  const slugs = named?.length ? named : DEFAULT_SOURCES;
  const resolved: SourceDef[] = [];
  for (const slug of slugs) {
    const source = getSource(slug);
    if (source) resolved.push(source);
  }
  return resolved;
}

/**
 * One logical search fans out to role x source. Mirrors the per-site query
 * construction on briansjobsearch.com: quoted title, the source's `site:`
 * clause, the literal word `remote` unless remote is excluded, then location.
 */
export function buildQueries(input: FindJobsInput): DiscoveryQuery[] {
  const freshnessHours = input.freshness_hours ?? 24;
  const sources = resolveSources(input.sources);
  const queries: DiscoveryQuery[] = [];

  for (const role of input.roles) {
    if (!role.trim()) continue;
    for (const source of sources) {
      const parts = [quoteRole(role), source.siteClause];
      if (input.remote !== false) parts.push("remote");
      if (input.seniority) parts.push(input.seniority);
      for (const keyword of input.keywords ?? []) parts.push(keyword);
      if (input.location) parts.push(input.location);
      for (const term of source.extraTerms ?? []) parts.push(term);
      for (const term of input.exclude ?? []) parts.push(`-${term.replace(/\s+/g, "")}`);
      queries.push({ query: parts.join(" "), source: source.slug, role, freshnessHours });
    }
  }
  return queries;
}
