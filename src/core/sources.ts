/**
 * The ATS registry, transcribed from the `sites` map and query builders in the
 * briansjobsearch.com homepage. See METHODOLOGY.md.
 */
export interface SourceDef {
  /** Stable slug used in `Job.source` and the `sources` tool parameter. */
  slug: string;
  label: string;
  /** Domains that identify a posting as belonging to this source. */
  domains: string[];
  /** The `site:` clause BJS appends for this source. */
  siteClause: string;
  /** Extra operators BJS appends for this source only. */
  extraTerms?: string[];
  /**
   * Sources whose postings carry an authoritative public timestamp we can read
   * during enrichment. These earn `freshness_confidence: "high"`.
   */
  structured?: boolean;
  /** Aggregators and reposts: kept, but always lose to a first-party ATS in dedupe. */
  aggregator?: boolean;
}

export const SOURCES: SourceDef[] = [
  {
    slug: "greenhouse",
    label: "Greenhouse",
    domains: ["greenhouse.io"],
    siteClause: "site:greenhouse.io",
    structured: true,
  },
  {
    slug: "lever",
    label: "Lever",
    domains: ["lever.co"],
    siteClause: "site:lever.co",
    extraTerms: ["-jobgether"],
    structured: true,
  },
  { slug: "ashby", label: "Ashby", domains: ["ashbyhq.com"], siteClause: "site:ashbyhq.com", structured: true },
  {
    slug: "workday",
    label: "Workday Jobs",
    domains: ["myworkdayjobs.com"],
    siteClause: "site:myworkdayjobs.com",
    structured: true,
  },
  { slug: "icims", label: "iCIMS", domains: ["icims.com"], siteClause: "site:icims.com" },
  {
    slug: "smartrecruiters",
    label: "SmartRecruiters",
    domains: ["jobs.smartrecruiters.com"],
    siteClause: "site:jobs.smartrecruiters.com",
    structured: true,
  },
  {
    slug: "workable",
    label: "Workable",
    // Postings live on apply.workable.com; jobs.workable.com is the cross-employer index.
    domains: ["jobs.workable.com", "apply.workable.com"],
    siteClause: "site:jobs.workable.com",
    structured: true,
  },
  // careers.tellent.com serves Recruitee boards at Recruitee's own /o/{slug} path
  // under its parent company's domain; site:recruitee.com does not reach them.
  {
    slug: "recruitee",
    label: "Recruitee",
    domains: ["recruitee.com", "careers.tellent.com"],
    siteClause: "(site:recruitee.com OR site:careers.tellent.com)",
    structured: true,
  },
  { slug: "breezy", label: "BreezyHR", domains: ["breezy.hr"], siteClause: "site:breezy.hr", structured: true },
  {
    slug: "paylocity",
    label: "Paylocity",
    domains: ["recruiting.paylocity.com"],
    siteClause: "site:recruiting.paylocity.com",
    structured: true,
  },
  { slug: "jazzhr", label: "JazzHR", domains: ["applytojob.com"], siteClause: "site:applytojob.com", structured: true },
  { slug: "jobvite", label: "Jobvite", domains: ["jobvite.com"], siteClause: "site:jobvite.com", structured: true },
  {
    slug: "teamtailor",
    label: "Teamtailor",
    domains: ["teamtailor.com"],
    siteClause: "site:teamtailor.com",
    structured: true,
  },
  // Staffing portals, where contract and W2 roles live. General search ranks
  // these worst: one requisition is syndicated across dozens of aggregators,
  // so the agency's own portal is outranked by copies of itself.
  // These five are expandable — their whole board reads in one or two requests —
  // so they belong in the plan on their own, ahead of the platforms that can
  // only be read a posting at a time. Buried in a group they were searched last
  // and marked as having no authoritative timestamp, both of which are wrong.
  { slug: "join", label: "join.com", domains: ["join.com"], siteClause: "site:join.com/companies", structured: true },
  {
    slug: "ultipro",
    label: "UKG / UltiPro",
    domains: ["recruiting.ultipro.com", "recruiting2.ultipro.com"],
    siteClause: "site:recruiting.ultipro.com",
    structured: true,
  },
  {
    slug: "isolved",
    label: "isolved",
    domains: ["isolvedhire.com"],
    siteClause: "site:isolvedhire.com",
    structured: true,
  },
  { slug: "jobscore", label: "JobScore", domains: ["jobscore.com"], siteClause: "site:jobscore.com", structured: true },
  { slug: "gohire", label: "GoHire", domains: ["jobs.gohire.io"], siteClause: "site:jobs.gohire.io", structured: true },
  {
    slug: "jobdiva",
    label: "JobDiva",
    domains: ["jobdiva.com"],
    siteClause: "site:jobdiva.com/candidates/myjobs",
    structured: true,
  },
  {
    slug: "pinpoint",
    label: "Pinpoint",
    domains: ["pinpointhq.com"],
    siteClause: "site:pinpointhq.com/postings",
    structured: true,
  },
  {
    slug: "personio",
    label: "Personio",
    domains: ["personio.com", "personio.de"],
    siteClause: "(site:jobs.personio.com OR site:jobs.personio.de)",
    structured: true,
  },
  { slug: "factorial", label: "Factorial", domains: ["factorialhr.com"], siteClause: "site:factorialhr.com" },
  // Expandable via the public Careers portal (`input#jobs`); dates need a detail
  // fetch (`Date_Opened`). A stale *.zohorecruit.com hit is a pointer to the
  // whole board, the same way Greenhouse/Lever/Ashby hits are.
  // Apple runs its own careers platform, for itself alone. It is one employer
  // among platforms, and it earns a place because roughly six thousand roles
  // are otherwise unreachable: no markup on the page, and a listing rendered
  // entirely from JavaScript.
  { slug: "apple", label: "Apple", domains: ["jobs.apple.com"], siteClause: "site:jobs.apple.com", structured: true },
  // Zoho runs regional data centres and a board lives on exactly one of them,
  // so .com alone reaches barely three-fifths of them: of the boards this tool
  // has catalogued, 1,084 are on .in and 477 on .eu.
  {
    slug: "zoho",
    label: "Zoho Recruit",
    domains: ["zohorecruit.com", "zohorecruit.in", "zohorecruit.eu", "zohorecruit.com.au"],
    siteClause: "(site:zohorecruit.com OR site:zohorecruit.in OR site:zohorecruit.eu OR site:zohorecruit.com.au)",
    structured: true,
  },
  { slug: "keka", label: "Keka", domains: ["keka.com"], siteClause: "site:keka.com" },
  { slug: "homerun", label: "Homerun", domains: ["homerun.co"], siteClause: "site:homerun.co" },
  // Expandable through its public job board API, which dates every posting.
  { slug: "gem", label: "Gem", domains: ["gem.com"], siteClause: "site:jobs.gem.com", structured: true },
  // dover.io 301s to dover.com and holds no postings; applications live at
  // app.dover.com/apply/{uuid}, which robots.txt leaves crawlable.
  { slug: "dover", label: "Dover", domains: ["app.dover.com", "dover.io"], siteClause: "site:app.dover.com/apply/" },
  // Boards live on hire.trakstar.com, and on recruiterbox.com under the old
  // company name — the feeds still link it, so both are searched.
  {
    slug: "trakstar",
    label: "Trakstar Hire",
    domains: ["hire.trakstar.com", "trakstar.com", "recruiterbox.com"],
    siteClause: "(site:hire.trakstar.com OR site:recruiterbox.com)",
    structured: true,
  },
  { slug: "cats", label: "CATS", domains: ["catsone.com"], siteClause: "site:catsone.com" },
  { slug: "careerpuck", label: "CareerPuck", domains: ["careerpuck.com"], siteClause: "site:careerpuck.com" },
  { slug: "gusto", label: "Gusto", domains: ["jobs.gusto.com"], siteClause: "site:jobs.gusto.com" },
  { slug: "talentreef", label: "TalentReef", domains: ["jobappnetwork.com"], siteClause: "site:jobappnetwork.com" },
  { slug: "trinet", label: "TriNet Hire", domains: ["trinethire.com"], siteClause: "site:trinethire.com" },
  {
    slug: "dayforce",
    label: "Dayforce",
    domains: ["dayforcehcm.com"],
    siteClause: "site:dayforcehcm.com",
    structured: true,
  },
  { slug: "avature", label: "Avature", domains: ["avature.net"], siteClause: "site:avature.net" },
  {
    slug: "oracle",
    label: "Oracle Cloud",
    domains: ["oraclecloud.com"],
    siteClause: "site:oraclecloud.com",
    structured: true,
  },
  {
    slug: "adp",
    label: "ADP",
    domains: ["workforcenow.adp.com", "myjobs.adp.com"],
    siteClause: "(site:workforcenow.adp.com OR site:myjobs.adp.com)",
    structured: true,
  },
  {
    slug: "applicantpro",
    label: "ApplicantPro",
    domains: ["applicantpro.com"],
    siteClause: "site:applicantpro.com/jobs",
    structured: true,
  },
  // Promoted out of "other ATS" once its boards became expandable: a hit here
  // now yields the whole board, and there are more BambooHR boards published
  // than Greenhouse ones.
  {
    slug: "bamboohr",
    label: "BambooHR",
    domains: ["bamboohr.com"],
    siteClause: "site:bamboohr.com/careers",
    structured: true,
  },
  {
    slug: "rippling",
    label: "Rippling",
    domains: ["rippling.com", "rippling-ats.com"],
    siteClause: "(site:rippling.com OR site:rippling-ats.com)",
    structured: true,
  },
  {
    slug: "workatastartup",
    label: "Y Combinator Work at a Startup",
    domains: ["workatastartup.com"],
    siteClause: "site:workatastartup.com",
  },
  { slug: "wellfound", label: "Wellfound", domains: ["wellfound.com"], siteClause: "site:wellfound.com" },
  // Public Notion pages use delegated web search because Notion's API cannot search across workspaces; verify_jobs reads each hit.
  { slug: "notion", label: "Notion", domains: ["notion.site"], siteClause: "site:notion.site" },
  {
    slug: "other-ats",
    label: "Other ATS platforms",
    domains: [
      "careerplug.com",
      "paycomonline.net",
      "successfactors.com",
      "taleo.net",
      "brassring.com",
      "csod.com",
      "comeet.com",
      "careers-page.com",
      "applicantstack.com",
      "careers.hireology.com",
      "pageuppeople.com",
      "work.fountain.com",
      "workstream.us",
      "recruitingbypaycor.com",
    ],
    siteClause:
      "(site:careerplug.com OR site:paycomonline.net" +
      " OR site:successfactors.com OR site:taleo.net OR site:brassring.com OR site:csod.com" +
      " OR site:comeet.com OR site:careers-page.com" +
      " OR site:applicantstack.com OR site:careers.hireology.com" +
      " OR site:pageuppeople.com OR site:work.fountain.com OR site:workstream.us" +
      " OR site:recruitingbypaycor.com)",
  },
  {
    slug: "staffing-ats",
    label: "Staffing and recruiting-agency ATS",
    domains: [
      "bullhornstaffing.com",
      "crelate.com",
      "loxo.co",
      "tempworks.com",
      "topechelon.com",
      "brightmove.com",
      "conrep.com",
      "akkencloud.com",
      "exelare.com",
      "mindscope.com",
      "trackerrms.com",
      "recruitcrm.io",
      "arithon.com",
    ],
    siteClause:
      "(site:bullhornstaffing.com OR site:crelate.com OR site:loxo.co OR site:tempworks.com" +
      " OR site:topechelon.com OR site:brightmove.com OR site:conrep.com" +
      " OR site:akkencloud.com OR site:exelare.com OR site:mindscope.com" +
      " OR site:trackerrms.com OR site:recruitcrm.io OR site:arithon.com)",
  },
  {
    slug: "public-sector-ats",
    label: "Public-sector, education and healthcare ATS",
    domains: [
      "governmentjobs.com",
      "peopleadmin.com",
      "symplicity.com",
      "healthcaresource.com",
      "talentedk12.com",
      "neogov.com",
    ],
    siteClause:
      "(site:governmentjobs.com OR site:peopleadmin.com OR site:symplicity.com" +
      " OR site:healthcaresource.com OR site:talentedk12.com OR site:neogov.com)",
  },
  {
    slug: "europe-ats",
    label: "European ATS platforms",
    domains: [
      "umantis.com",
      "rexx-systems.com",
      "dvinci.de",
      "jobware.de",
      "stepstone.de",
      "talention.com",
      "easycruit.com",
      "reachmee.com",
      "webcruiter.com",
      "carerix.com",
      "skeeled.com",
      "digitalrecruiters.com",
      "welcometothejungle.com",
      "prospective.ch",
      "hellowork.com",
      "jobiqo.com",
      "in-recruiting.com",
      "arca24.com",
      "talentsquare.com",
      "jobylon.com",
      "talentlyft.com",
      "recruitis.io",
      "gupy.io",
      "hiringroom.com",
      "tribepad.com",
      "eploy.co.uk",
      "hireserve.com",
      "jobtrain.co.uk",
      "firefishsoftware.com",
      "amris.com",
      "blueoctopus.co.uk",
      "beapplied.com",
      "cezannehr.com",
      "talentsoft.com",
      "corehr.com",
      "kenoby.com",
    ],
    siteClause:
      "(site:umantis.com OR site:rexx-systems.com OR site:dvinci.de OR site:jobware.de" +
      " OR site:stepstone.de OR site:talention.com OR site:easycruit.com" +
      " OR site:reachmee.com OR site:webcruiter.com OR site:carerix.com OR site:skeeled.com" +
      " OR site:digitalrecruiters.com OR site:welcometothejungle.com OR site:prospective.ch" +
      " OR site:hellowork.com OR site:jobiqo.com OR site:in-recruiting.com" +
      " OR site:arca24.com OR site:talentsquare.com OR site:jobylon.com" +
      " OR site:talentlyft.com OR site:recruitis.io OR site:gupy.io OR site:hiringroom.com" +
      " OR site:tribepad.com OR site:eploy.co.uk OR site:hireserve.com" +
      " OR site:jobtrain.co.uk OR site:firefishsoftware.com OR site:amris.com" +
      " OR site:blueoctopus.co.uk OR site:beapplied.com OR site:cezannehr.com" +
      " OR site:talentsoft.com OR site:corehr.com OR site:kenoby.com)",
  },
  {
    slug: "smb-ats",
    label: "Smaller and regional ATS platforms",
    domains: [
      "higherme.com",
      "idealtraits.com",
      "teamengine.io",
      "talentnest.com",
      "pyjamahr.com",
      "jobsoid.com",
      "hirehive.com",
      "zwayam.com",
      "talentera.com",
      "birddoghr.com",
      "hyrell.com",
      "njoyn.com",
      "placementpartner.com",
      "livehire.com",
      "peoplefluent.com",
      "slideroom.com",
      "smarterselect.com",
      "arcoro.com",
      "sensehq.com",
    ],
    siteClause:
      "(site:higherme.com OR site:idealtraits.com OR site:teamengine.io" +
      " OR site:talentnest.com OR site:pyjamahr.com OR site:jobsoid.com OR site:hirehive.com" +
      " OR site:zwayam.com OR site:talentera.com OR site:birddoghr.com OR site:hyrell.com" +
      " OR site:njoyn.com OR site:placementpartner.com OR site:livehire.com" +
      " OR site:peoplefluent.com OR site:slideroom.com OR site:smarterselect.com" +
      " OR site:arcoro.com OR site:sensehq.com)",
  },
  {
    slug: "careers-pages",
    label: "Careers pages",
    domains: [],
    siteClause: "(site:careers.* OR site:*/careers/* OR site:*/career/*)",
  },
  { slug: "jobs-subdomain", label: "Jobs subdomain", domains: [], siteClause: "site:jobs.*" },
  {
    slug: "other-pages",
    label: "Other job pages",
    domains: [],
    siteClause:
      "(site:*/employment/* OR site:*/vacancies/* OR site:*/opportunities/* OR site:*/openings/* OR site:*/join-us/* OR site:*/work-with-us/*)",
  },
  // Staffing-agency reqs (C2C/contract). Indexed heavily (~95,600 pages), and the
  // listing table carries a real per-row timestamp, but no posting names its end
  // client, so a hit can never be attributed to an employer: aggregator only.
  {
    slug: "nvoids",
    label: "Nvoids (staffing)",
    domains: ["jobs.nvoids.com"],
    siteClause: "site:jobs.nvoids.com/job_details.jsp",
    aggregator: true,
  },
  {
    slug: "builtin",
    label: "Built In",
    domains: ["builtin.com"],
    siteClause: "site:builtin.com/job/",
    aggregator: true,
  },
  {
    slug: "glassdoor",
    label: "Glassdoor",
    domains: ["glassdoor.com"],
    siteClause: "site:glassdoor.com/job-listing/",
    aggregator: true,
  },
];

/** Sources searched when the caller does not name a subset. Aggregators opt in. */
/**
 * Boards inside a supported ATS whose postings are not distinct job openings,
 * as `source:token` with the reason each one is here.
 *
 * `aggregator` on SourceDef cannot express this: it excludes a whole platform,
 * and Lever is a first-party ATS that must stay. Nor can a search clause —
 * `-jobgether` has been on Lever's query since the beginning, but negative
 * operators are commonly ignored by search engines (plan_search says so
 * itself), and these postings never pass through a search engine anyway.
 * expand_boards reads the board directly, where no query clause applies. The
 * guard has to live here.
 *
 * Three different failures land in the same place, so each entry states which:
 *
 *   re-posted   the board belongs to a company that lists other employers'
 *               jobs, so a posting is a copy attributed to the wrong company
 *   duplicated  the board multiplies a handful of real openings across a long
 *               list of cities, so a posting is the same job counted again
 *   undifferentiated
 *               the board carries many postings that do not describe distinct
 *               openings at a distinct employer — a job-search product
 *               advertising generic roles under its own name, which collects
 *               applicants rather than filling a named job
 *
 * Keep this short and evidenced — measurements are in
 * test-runs/2026-08-26/run-log.md. A staffing agency hiring for its own clients
 * is a real employer and stays.
 */
export const EXCLUDED_BOARDS = new Map<string, string>([
  [
    "lever:jobgether",
    're-posted: an aggregator listing other employers\' jobs — 4,513 postings, all located "US", ' +
      "supplying 37% of one role search and 29% of another",
  ],
  [
    "lever:bluelightconsulting",
    "duplicated: 715 postings that are two roles repeated once per Latin American city " +
      "(Managua, León, Granada, Comayagua, Santa Cruz…), so the board is ~350x the same openings",
  ],
  [
    "ashby:careerswift.ai",
    "undifferentiated: 79 postings, 79 distinct titles, every one attributed to Careerswift.ai " +
      'itself and located only "United States", all generic back-office roles (Order Entry Clerk, ' +
      "Data Entry Specialist, Claims Processing Specialist) — a job-search product, not an employer " +
      "with 79 open clerical posts. Operator decision, 2026-08-28",
  ],
]);

/** Why this board is not expanded, or null if it is a normal employer board. */
export function excludedBoardReason(source: string, token: string): string | null {
  return EXCLUDED_BOARDS.get(`${source}:${token.toLowerCase()}`) ?? null;
}

/** Whether this board's postings are not distinct openings and must not be expanded. */
export function isExcludedBoard(source: string, token: string): boolean {
  return excludedBoardReason(source, token) !== null;
}

/**
 * The one canonical form of a `sources` list: trimmed, lowercased, deduplicated,
 * and undefined when nothing survives — an empty list means the same thing as
 * omitting the field, and returning `[]` gave those two equivalent requests
 * different sweep keys.
 */
export function normalizeSources(sources?: string[]): string[] | undefined {
  if (!sources) return undefined;
  const named = [...new Set(sources.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  return named.length ? named : undefined;
}

export const DEFAULT_SOURCES = SOURCES.filter((s) => !s.aggregator).map((s) => s.slug);

/** Whether a source list selects exactly what naming none does. */
export function allDefaultSources(sources: string[] | undefined): boolean {
  if (!sources?.length) return true;
  const named = new Set(sources);
  return named.size === DEFAULT_SOURCES.length && DEFAULT_SOURCES.every((slug) => named.has(slug));
}

const BY_SLUG = new Map(SOURCES.map((s) => [s.slug, s]));

export function getSource(slug: string): SourceDef | undefined {
  return BY_SLUG.get(slug);
}

/** Longest-suffix domain match, so `boards.greenhouse.io` resolves to greenhouse. */
export function sourceForUrl(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "web";
  }
  let best: { slug: string; len: number } | undefined;
  for (const source of SOURCES) {
    for (const domain of source.domains) {
      const d = domain.split("/")[0];
      if (host === d || host.endsWith(`.${d}`)) {
        if (!best || d.length > best.len) best = { slug: source.slug, len: d.length };
      }
    }
  }
  return best?.slug ?? "web";
}
