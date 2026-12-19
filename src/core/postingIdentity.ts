/** Which posting a URL names, read the way each platform writes its links, so a board, tenant, place or title is never mistaken for the posting. */

/** Query parameters that name one posting; losing one in a redirect means the posting is no longer what the page shows. */
export const POSTING_ID_PARAMS = [
  "gh_jid",
  "jobid",
  "job_id",
  "jid",
  "requisitionid",
  "req_id",
  "reqid",
  "postingid",
  "posting_id",
  "opportunityid",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A language folder such as en, en-US or pt_BR. */
const LOCALE = /^[a-z]{2}(?:[-_][a-z]{2})?$/i;

/** Hosts whose first path segment is the employer, where a two-letter one is a name rather than a language. */
const TENANT_FIRST = new Set([
  "jobs.lever.co",
  "jobs.eu.lever.co",
  "jobs.ashbyhq.com",
  "ats.rippling.com",
  "jobs.smartrecruiters.com",
  "careers.smartrecruiters.com",
  "jobs.gohire.io",
]);

/** Those hosts' platforms, where one runs several hosts. */
const PLATFORM_OF: Record<string, string> = {
  "jobs.eu.lever.co": "jobs.lever.co",
  "careers.smartrecruiters.com": "jobs.smartrecruiters.com",
};

/** The employer a link names on a platform that puts it in the path, or null where the link names none. */
function employerOf(raw: string): { platform: string; employer: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const employer = segments[0] === "embed" ? param(url, "for") : segments[0];
    return employer ? { platform: "greenhouse", employer: employer.toLowerCase() } : null;
  }
  if (!TENANT_FIRST.has(host)) return null;
  // Rippling can put a language such as en-US first; a bare two-letter segment is an employer.
  const employer = segments.find((s) => !(LOCALE.test(s) && s.length > 2));
  // SmartRecruiters' apply form starts with its own name and puts the employer further on.
  if (!employer || /^(?:oneclick-ui|ni)$/i.test(employer)) return null;
  return { platform: PLATFORM_OF[host] ?? host, employer: employer.toLowerCase() };
}

/** Whether two links on one platform name different employers; Lever, Ashby, Greenhouse and SmartRecruiters never move a job from one to another. */
export function namesAnotherEmployer(from: string, to: string): boolean {
  const [a, b] = [employerOf(from), employerOf(to)];
  return a !== null && b !== null && a.platform === b.platform && a.employer !== b.employer;
}

/** Path words that are followed by a posting's own number. */
const BEFORE_ID = /^(?:jobs?|details?|view|postings?|positions?|openings?|requisitions?|vacanc(?:y|ies))$/i;

/** Path words that follow a posting's id and say what to do with it. */
const AFTER_ID = /^(?:apply|application|details?|job|login|thanks)$/i;

/** Where a URL states its posting id, and the namespace that id belongs to, so two providers' numbers are never compared as one. */
export interface PostingIdentity {
  /** Who issued the id: a provider and tenant where the platform is known, otherwise the host and path that served the URL. */
  namespace: string;
  id: string;
  /** The platform whose link format was recognised, so a change of tenant on it is known to be a different employer. */
  provider?: string;
}

/** A path segment's posting id: the whole segment when it is a number or UUID, the whole reference after the last underscore, otherwise every digit run in it. */
function segmentId(segment: string): string | null {
  if (UUID.test(segment) || /^\d+$/.test(segment)) return segment.toLowerCase();
  // A requisition reference after the last underscore (R12345, JR-0042, REQ-0042, 2026-101), read whole so JR-0042 and REQ-0042 differ.
  const suffix = /_([a-z0-9-]*\d[a-z0-9-]*)$/i.exec(segment);
  if (suffix) return suffix[1]!.toLowerCase();
  const runs = segment.match(/\d+/g) ?? [];
  return runs.some((run) => run.length >= 4) ? runs.join("-") : null;
}

type Reader = (url: URL, host: string, segments: string[]) => PostingIdentity | null | undefined;

const known = (provider: string, tenant: string, id: string | null | undefined): PostingIdentity | null =>
  id ? { namespace: tenant ? `${provider}/${tenant.toLowerCase()}` : provider, id: id.toLowerCase(), provider } : null;

/** One reader per link format; undefined means the host is not this reader's, null means it is and the URL names no posting. */
const READERS: Reader[] = [
  // gh_jid is Greenhouse's own id wherever an employer embeds it, so it shares the board URL's namespace.
  (url) => {
    const id = param(url, "gh_jid");
    return id ? known("greenhouse", "", id) : undefined;
  },
  // UltiPro's path holds the board's UUID; only the opportunityId parameter names a posting.
  (url, host) =>
    /(^|\.)(?:ultipro\.com|ultipro\.ca|ukg\.net)$/.test(host) && /\/jobboard\//i.test(url.pathname)
      ? known("ultipro", "", param(url, "opportunityid"))
      : undefined,
  // ADP numbers postings per customer, and its customer is the cid.
  (url, host) => {
    const cid = host === "workforcenow.adp.com" ? param(url, "cid") : null;
    return cid ? known("adp", cid, param(url, "jobid")) : undefined;
  },
  // Dayforce: [/locale]/<tenant>/<site>/jobs/<id>, numbered per tenant.
  (_url, host, segments) => {
    if (host !== "jobs.dayforcehcm.com") return undefined;
    const at = segments.findIndex((s, i) => i >= 2 && /^jobs$/i.test(s));
    return at < 0 ? null : known("dayforce", segments[at - 2]!, numeric(segments[at + 1]));
  },
  // Workday writes <title>_<reference>; a title's own punctuation becomes dashes, so the reference starts at the first underscore.
  (_url, host, segments) => {
    if (!host.endsWith(".myworkdayjobs.com")) return undefined;
    const slug = segments.filter((s) => !/^apply/i.test(s)).at(-1) ?? "";
    const reference = /^[^_]*_+(.+)$/.exec(slug)?.[1];
    return known("workday", host.split(".")[0]!, reference && /\d/.test(reference) ? reference : null);
  },
  // Workable's shortcode, from /<account>/j/<code> or /j/<code>; its aggregator pages carry a different one.
  (_url, host, segments) => {
    if (host !== "workable.com" && !host.endsWith(".workable.com")) return undefined;
    const at = segments.findIndex((s) => /^(?:j|view)$/i.test(s));
    const code = at < 0 ? undefined : segments[at + 1];
    if (!code || !/^[a-z0-9]{6,}$/i.test(code)) return null;
    return known(segments[at]!.toLowerCase() === "j" ? "workable" : "workable-view", "", code);
  },
  // JOIN's id is the number its slug starts with; the words after it, and any -2 a renamed posting gains, are not part of it.
  (_url, host, segments) =>
    host === "join.com" && segments[0] === "companies" && segments[2]
      ? known("join", "", /^(\d{4,})(?:-|$)/.exec(segments[2])?.[1])
      : undefined,
  // Greenhouse ids are global across its board hosts, which is what makes a board URL equal to the employer's gh_jid page.
  (url, host, segments) => {
    if (!/(^|\.)greenhouse\.io$/.test(host)) return undefined;
    const at = segments.indexOf("jobs");
    return known("greenhouse", "", numeric(segments[at + 1]) ?? param(url, "token"));
  },
  // Breezy's id is the hex code its slug starts with; digits later in the slug are the title's.
  (_url, host, segments) =>
    host.endsWith(".breezy.hr") && segments[0] === "p"
      ? known("breezy", host.split(".")[0]!, /^([0-9a-f]{10,})(?:-|$)/i.exec(segments[1] ?? "")?.[1])
      : undefined,
  // JazzHR's id is the code after /apply/, and the slug after that is the title.
  (_url, host, segments) =>
    host.endsWith(".applytojob.com") && segments[0] === "apply"
      ? known(
          "jazzhr",
          host.split(".")[0]!,
          segments.slice(1).find((s) => !/^(?:jobs|details)$/i.test(s)),
        )
      : undefined,
  (_url, host, segments) => {
    if (host !== "jobs.jobvite.com") return undefined;
    const at = segments.indexOf("job");
    return at < 1 ? null : known("jobvite", segments[at - 1]!, segments[at + 1]);
  },
  // Recruitee links carry only the title's slug, whose digits are not an id.
  (_url, host) => (host.endsWith(".recruitee.com") ? null : undefined),
];

/** A query parameter's value whatever the case of its name, or null when absent or blank. */
function param(url: URL, name: string): string | null {
  for (const [key, value] of url.searchParams) if (key.toLowerCase() === name && value.trim()) return value.trim();
  return null;
}

function numeric(segment: string | undefined): string | null {
  return segment && /^\d+$/.test(segment) ? segment : null;
}

/** The id on a host with no known link format, scoped to the path before it, so two tenants on one host never share a number. */
function genericIdentity(url: URL, host: string, segments: string[]): PostingIdentity | null {
  for (const name of POSTING_ID_PARAMS) {
    const id = param(url, name);
    if (id) return { namespace: host, id: id.toLowerCase() };
  }
  const scoped = (at: number, id: string): PostingIdentity => {
    const path = segments.slice(0, at);
    // A language folder is only ever the first segment, and a two-letter first segment on a shared host is an employer.
    if (path[0] && LOCALE.test(path[0]) && (path[0].length > 2 || !TENANT_FIRST.has(host))) path.shift();
    return { namespace: `${host}/${path.join("/").toLowerCase()}`, id };
  };
  const first = Math.max(0, segments.length - 3);
  // A whole number that follows "jobs" or is long enough to be an id outranks digits found inside a title's slug.
  for (let at = segments.length - 1; at >= first; at--) {
    const id = numeric(segments[at]);
    if (id && (id.length >= 5 || BEFORE_ID.test(segments[at - 1] ?? ""))) return scoped(at, id);
  }
  for (let at = segments.length - 1; at >= first; at--) {
    const id = segmentId(segments[at]!);
    if (!id) continue;
    // A UUID above a page name is the board that page belongs to; above an action or a title slug it is the posting.
    const next = segments[at + 1];
    if (UUID.test(segments[at]!) && next && !AFTER_ID.test(next) && !next.includes("-")) return null;
    return scoped(at, id);
  }
  return null;
}

/** The posting's identity as the URL states it, or null when the URL carries none. */
export function postingIdentity(raw: string): PostingIdentity | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const segments = url.pathname.split("/").filter(Boolean);
  for (const read of READERS) {
    const identity = read(url, host, segments);
    if (identity !== undefined) return identity;
  }
  return genericIdentity(url, host, segments);
}

/** The posting's own id as the URL states it, from an identity parameter or the path, or null when the URL carries none. */
export function postingIdOf(raw: string): string | null {
  return postingIdentity(raw)?.id ?? null;
}

/** Whether two URLs' stated ids agree: `same` when one issuer states equal ids, `different` when one issuer states different ids, `unrelated` when both state ids from different issuers, null when either states none. */
export function compareIdentity(a: string, b: string): { same: boolean; unrelated?: true } | null {
  const [x, y] = [postingIdentity(a), postingIdentity(b)];
  if (!x || !y) return null;
  if (x.namespace !== y.namespace) return { same: false, unrelated: true };
  return { same: x.id === y.id };
}
