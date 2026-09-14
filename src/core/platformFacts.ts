import type { BoardSource } from "./expandBoards.js";

/**
 * What each expandable platform actually publishes, and how it is reached.
 *
 * These are measured against live boards, not inferred from a dataset — every
 * row here was checked by calling the endpoint named in it. The table in the
 * README is generated from this file, so the documentation cannot drift away
 * from what the code does: `npm run docs:platforms` rewrites it, and the test
 * suite fails if a platform gains a fetcher without gaining a row.
 *
 * `date` is the field the *board* is read from. Several platforms state it only
 * on a per-posting endpoint, which costs a request per job rather than per
 * board; those say so, because it is the difference between a cheap board read
 * and an expensive one.
 */
export interface PlatformFact {
  label: string;
  /** How the board is reached, in a few words. */
  how: string;
  /** The endpoint, so a reader can check the claim without hunting for it. */
  endpoint: string;
  /** Whether the board can be read without a key. */
  keyless: boolean;
  /**
   * True when reading the board costs a request per posting rather than per
   * board. Stated rather than inferred from `how`, because the difference is
   * the difference between a board that is cheap to sweep and one that is not,
   * and it should not depend on how a sentence happens to be worded.
   */
  perPosting: boolean;
  /** The publish-date field, or null when the platform states none. */
  date: string | null;
  /** Timestamp granularity: to the minute, to the day, or none at all. */
  precision: "time" | "day" | "none";
  /** The pay field, where the platform states one outright. */
  pay: string | null;
  /** The remote field, where the platform states one outright. */
  remote: string | null;
  notes?: string;
}

export const PLATFORM_FACTS: Record<BoardSource, PlatformFact> = {
  greenhouse: {
    label: "Greenhouse",
    how: "public board API",
    endpoint: "boards-api.greenhouse.io/v1/boards/<token>/jobs",
    keyless: true,
    perPosting: false,
    date: "first_published",
    precision: "time",
    pay: null,
    remote: null,
  },
  lever: {
    label: "Lever",
    how: "public board API",
    endpoint: "api.lever.co/v0/postings/<token>?mode=json",
    keyless: true,
    perPosting: false,
    date: "createdAt",
    precision: "time",
    pay: "salaryRange, salaryDescriptionPlain",
    remote: null,
    notes: "Pay also hides in a titled `lists[]` section.",
  },
  ashby: {
    label: "Ashby",
    how: "public board API",
    endpoint: "api.ashbyhq.com/posting-api/job-board/<token>",
    keyless: true,
    perPosting: false,
    date: "publishedAt",
    precision: "time",
    pay: "compensation",
    remote: "workplaceType, isRemote",
  },
  smartrecruiters: {
    label: "SmartRecruiters",
    how: "public board API",
    endpoint: "api.smartrecruiters.com/v1/companies/<token>/postings",
    keyless: true,
    perPosting: false,
    date: "releasedDate",
    precision: "time",
    pay: null,
    remote: "location.remote",
    notes: "`compensation` appears on 14–16% but its shape is unverified, so it is not read.",
  },
  breezy: {
    label: "Breezy HR",
    how: "public board API",
    endpoint: "<token>.breezy.hr/json",
    keyless: true,
    perPosting: false,
    date: "published_date",
    precision: "time",
    pay: "salary",
    remote: "location.is_remote",
  },
  workday: {
    label: "Workday",
    how: "POST board API, then a detail call per job",
    endpoint: "<tenant>.<wdN>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs",
    keyless: true,
    perPosting: true,
    date: "startDate (detail)",
    precision: "day",
    pay: null,
    remote: "remoteType (detail)",
    notes: 'The listing says only "Posted 30+ Days Ago"; the exact date needs the detail endpoint.',
  },
  rippling: {
    label: "Rippling",
    how: "board API, then a page fetch per job",
    endpoint: "api.rippling.com/platform/api/ats/v1/board/<token>/jobs",
    keyless: true,
    perPosting: true,
    date: "createdOn (posting page)",
    precision: "time",
    pay: null,
    remote: null,
  },
  paylocity: {
    label: "Paylocity",
    how: "JSON embedded in the listing page",
    endpoint: "recruiting.paylocity.com/recruiting/jobs/All/<uuid>",
    keyless: true,
    perPosting: false,
    date: "PublishedDate",
    precision: "time",
    pay: 'posting page ("Salary Description")',
    remote: "IsRemote",
    notes:
      "The token is a UUID; the readable name in the URL is decorative. The board carries neither pay nor an employer name — Description is truncated to ~110 characters and the token is not readable — so both are read from the posting page.",
  },
  join: {
    label: "join.com",
    how: "__NEXT_DATA__ in the page",
    endpoint: "join.com/companies/<token>",
    keyless: true,
    perPosting: false,
    date: "createdAt",
    precision: "time",
    pay: "salaryAmountFrom/To",
    remote: "remoteType, workplaceType",
  },
  ultipro: {
    label: "UKG / UltiPro",
    how: "POST board view",
    endpoint: "<tenant>.ultipro.com/.../JobBoardView/LoadSearchResults",
    keyless: true,
    perPosting: false,
    date: "PostedDate",
    precision: "time",
    pay: "PayRange",
    remote: null,
  },
  personio: {
    label: "Personio",
    how: "XML feed per board",
    endpoint: "<token>.jobs.personio.de/xml",
    keyless: true,
    perPosting: false,
    date: "createdAt",
    precision: "time",
    pay: null,
    remote: null,
  },
  jobvite: {
    label: "Jobvite",
    how: "JSON-LD, a page fetch per job",
    endpoint: "jobs.jobvite.com/<token>",
    keyless: true,
    perPosting: true,
    date: "datePosted",
    precision: "time",
    pay: null,
    remote: null,
  },
  adp: {
    label: "ADP",
    how: "public career-centre API",
    endpoint: "workforcenow.adp.com/.../staffing/v1/job-requisitions",
    keyless: true,
    perPosting: false,
    date: "postDate",
    precision: "time",
    pay: "payGradeRange",
    remote: null,
  },
  oracle: {
    label: "Oracle HCM",
    how: "public recruiting API",
    endpoint: "<tenant>.oraclecloud.com/hcmRestApi/.../recruitingCEJobRequisitions",
    keyless: true,
    perPosting: false,
    date: "PostedDate",
    precision: "day",
    pay: null,
    remote: "WorkplaceTypeCode",
  },
  jazzhr: {
    label: "JazzHR",
    how: "listing scrape, then JSON-LD per job",
    endpoint: "<token>.applytojob.com/apply",
    keyless: true,
    perPosting: true,
    date: "datePosted (posting page)",
    precision: "time",
    pay: null,
    remote: null,
    notes: "The public dataset records 0% of 145,000 postings as dated; every posting page states one.",
  },
  isolved: {
    label: "isolved",
    how: "sitemap, then JSON-LD per job",
    endpoint: "<token>.isolvedhire.com",
    keyless: true,
    perPosting: true,
    date: "startDateRef / datePosted",
    precision: "day",
    pay: "minSalary/maxSalary",
    remote: "workplaceType",
  },
  jobscore: {
    label: "JobScore",
    how: "public board API",
    endpoint: "careers.jobscore.com/careers/<token>",
    keyless: true,
    perPosting: false,
    date: "opened_date",
    precision: "day",
    pay: "formatted_public_compensation",
    remote: null,
    notes: "The field is `opened_date`, not the `posted_at` that was guessed at first.",
  },
  gohire: {
    label: "GoHire",
    how: "listing, then JSON-LD per job",
    endpoint: "jobs.gohire.io/<token>",
    keyless: true,
    perPosting: true,
    date: "posted_timestamp / datePosted",
    precision: "day",
    pay: null,
    remote: null,
  },
  bamboohr: {
    label: "BambooHR",
    how: "listing, then a detail call per job",
    endpoint: "<token>.bamboohr.com/careers/list + /careers/<id>/detail",
    keyless: true,
    perPosting: true,
    date: "datePosted (detail)",
    precision: "day",
    pay: "compensation",
    remote: null,
    notes:
      "The listing dates nothing; the detail endpoint dates everything. `isRemote` is null on every posting seen and is not read.",
  },
  applicantpro: {
    label: "ApplicantPro",
    how: "page for the site id, then its feed",
    endpoint: "<token>.applicantpro.com/core/jobs/<siteId>?getParams=…",
    keyless: true,
    perPosting: false,
    date: "startDateRef",
    precision: "day",
    pay: "minSalary/maxSalary/payTypeFrame",
    remote: "workplaceType",
    notes: "An isolved product, sharing its field names. Omitting `getParams` returns a PHP error, not a 400.",
  },
  trakstar: {
    label: "Trakstar Hire",
    how: "RSS feed per board",
    endpoint: "<token>.hire.trakstar.com/jobfeeds/<token>",
    keyless: true,
    perPosting: false,
    date: "pubDate",
    precision: "day",
    pay: null,
    remote: null,
    notes: "Formerly Recruiterbox; its feeds still link the old domain.",
  },
  pinpoint: {
    label: "Pinpoint",
    how: "public board API, then a page fetch per job",
    endpoint: "<token>.pinpointhq.com/postings.json",
    keyless: true,
    perPosting: true,
    date: "datePosted (posting page)",
    precision: "time",
    pay: "compensation_minimum/maximum",
    remote: "workplace_type",
    notes: "The board states no date at all, only `deadline_at`. `compensation_visible: false` is honoured.",
  },
  teamtailor: {
    label: "Teamtailor",
    how: "RSS feed per career site",
    endpoint: "<token>.teamtailor.com/jobs.rss",
    keyless: true,
    perPosting: false,
    date: "pubDate",
    precision: "time",
    pay: null,
    remote: "remoteStatus",
    notes: "The sibling `/jobs.json` drops `remoteStatus` and the structured locations.",
  },
  recruitee: {
    label: "Recruitee",
    how: "public offers API",
    endpoint: "<token>.recruitee.com/api/offers/",
    keyless: true,
    perPosting: false,
    date: "published_at",
    precision: "time",
    pay: "salary.{min,max,period,currency}",
    remote: "remote",
    notes: "The only platform here that states currency as its own field. `created_at` can be days earlier.",
  },
  workable: {
    label: "Workable",
    how: "public widget API",
    endpoint: "apply.workable.com/api/v1/widget/accounts/<token>?details=true",
    keyless: true,
    perPosting: false,
    date: "published_on",
    precision: "day",
    pay: null,
    remote: "telecommuting",
    notes: "Repeats a job once per location under one `shortcode`; rows are collapsed.",
  },
  jobdiva: {
    label: "JobDiva",
    how: "public XML portal feed",
    endpoint: "www<N>.jobdiva.com/candidates/myjobs/getportaljobs.jsp?a=<account>",
    keyless: true,
    perPosting: false,
    date: "issuedate",
    precision: "time",
    pay: "ratemin/ratemax/rateper",
    remote: "onsiteflexibility",
    notes:
      "The finest timestamp here — to the minute. `onsiteflexibility` is a share of flexibility, not of attendance: 100 is fully remote.",
  },
  zoho: {
    label: "Zoho Recruit",
    how: "Careers HTML list, then a detail page per dated job",
    endpoint: "<token>.zohorecruit.com/jobs/Careers (+ /jobs/careers/<id>/…)",
    keyless: true,
    perPosting: true,
    date: "Date_Opened (detail)",
    precision: "day",
    pay: null,
    remote: "Remote_Job",
    notes:
      "The Careers page embeds every open role in `input#jobs` but no dates; `Date_Opened` is only on the detail page. Dates are fetched only for role matches so a portal sweep stays cheap.",
  },
  dayforce: {
    label: "Dayforce",
    how: "anonymous tenant job feed",
    endpoint: "www.dayforcehcm.com/api/<tenant>/V1/JobFeeds",
    keyless: true,
    perPosting: false,
    date: "DatePosted",
    precision: "day",
    pay: "MinHiringRate/MaxHiringRate/HiringRate",
    remote: "IsVirtualLocation",
    notes:
      "`DatePosted` has no offset or documented timezone, so only its calendar day is retained. Anonymous feed access is tenant-configurable; numeric pay fields do not state a currency.",
  },
  apple: {
    label: "Apple",
    how: "Apple's own careers API: a CSRF token and its cookies, then a paged search",
    endpoint: "jobs.apple.com/api/v1/search (POST, newest first)",
    keyless: true,
    perPosting: false,
    date: "postDateInGMT",
    precision: "time",
    pay: null,
    remote: "homeOffice",
    notes:
      "One employer, not a platform, and the only route to roughly six thousand roles: Apple publishes no schema.org markup even on a job page, and its listing renders entirely from JavaScript. The token comes back as a header on the request that sets the session cookie, and the search needs both.",
  },
};
