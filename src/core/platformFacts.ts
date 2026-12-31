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
    notes: "A titled `lists[]` section can also contain pay information.",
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
    how: "public board API, 100 postings a page",
    endpoint: "api.smartrecruiters.com/v1/companies/<token>/postings",
    keyless: true,
    perPosting: false,
    date: "releasedDate",
    precision: "time",
    pay: null,
    remote: "location.remote",
    notes: "The board reader skips the unverified `compensation` field.",
  },
  breezy: {
    label: "Breezy HR",
    how: "public board API",
    endpoint: "<token>.breezy.hr/json",
    keyless: true,
    perPosting: true,
    date: "datePosted (page)",
    precision: "day",
    pay: "salary",
    remote: "location.remote_details",
    notes:
      "The feed's `published_date` moves when an employer republishes a job, so matching jobs inside the window are dated from their own pages, up to 40 a board.",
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
    notes:
      "The listing can give a relative age. The reader looks for `startDate` in the job details for a calendar date.",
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
    notes:
      "Keeps every listing and dates up to 40 a board from their own pages, listings the search accepts by title or keyword first; the rest stay undated and are counted in a warning.",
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
    notes: "The board token is a UUID. The posting page can supply the employer name and pay.",
  },
  join: {
    label: "join.com",
    how: "page data in the listing, then a page fetch per job",
    endpoint: "join.com/companies/<token>",
    keyless: true,
    perPosting: true,
    date: "createdAt / datePosted (posting page)",
    precision: "time",
    pay: "salaryAmountFrom/To",
    remote: "remoteType, workplaceType",
    notes:
      "Reads up to 20 listing pages and dates up to 40 postings a board from their own pages, those matching the search first; a board cut short by either limit, or by a later page that fails (body included), cannot be parsed, comes back empty or repeats an earlier page, keeps the pages it read and is reported as partly read: in expand_boards meta.boards_partial, as a count in a sweep's meta.boards_partial, and as a capped catalog leg.",
  },
  ultipro: {
    label: "UKG / UltiPro",
    how: "POST board view, 100 a page",
    endpoint: "recruiting2 or recruiting.ultipro.com/<tenant>/JobBoard/<id>/JobBoardView/LoadSearchResults",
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
    how: "public career-centre API, 20 postings a page",
    endpoint: "workforcenow.adp.com/.../staffing/v1/job-requisitions",
    keyless: true,
    perPosting: false,
    date: "postDate",
    precision: "day",
    pay: "payGradeRange",
    remote: null,
  },
  oracle: {
    label: "Oracle HCM",
    how: "public recruiting API, 200 postings a page",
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
    precision: "day",
    pay: null,
    remote: null,
    notes: "The reader checks each posting page for a structured publication date.",
  },
  isolved: {
    label: "isolved",
    how: "page for the site id, then its feed (ApplicantPro's)",
    endpoint: "<token>.isolvedhire.com/core/jobs/<siteId>?getParams=…",
    keyless: true,
    perPosting: false,
    date: "startDateRef",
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
    notes: "The reader uses `opened_date` for the posting date.",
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
    notes: "The reader obtains dates from job details and ignores the unreliable listing field `isRemote`.",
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
    notes: "The reader extracts the site ID from the page and sends `getParams` with the feed request.",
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
    notes: "Feeds can still link to the former Recruiterbox domain.",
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
    notes: "The reader looks for the posting date on the detail page and respects `compensation_visible: false`.",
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
    notes:
      "Salary data can include a currency. The posting date uses `published_at`, which can be later than `created_at`.",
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
    notes: "For rows sharing a `shortcode`, the reader keeps the most specific location.",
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
      "The reader treats an `onsiteflexibility` value of 50 or higher as a remote signal. Check for hybrid requirements.",
  },
  zoho: {
    label: "Zoho Recruit",
    how: "Careers HTML list, then a detail page per job the list leaves undated",
    endpoint: "<token>.zohorecruit.com/jobs/Careers (+ /jobs/careers/<id>/…)",
    keyless: true,
    perPosting: true,
    date: "Date_Opened (list, else detail)",
    precision: "day",
    pay: null,
    remote: "Remote_Job",
    notes:
      "The Careers page embeds roles in `input#jobs`. A row's own `Date_Opened` dates it; the reader opens detail pages only for matching roles the list leaves undated.",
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
      "The reader keeps only the calendar day from `DatePosted`. Anonymous feed access depends on the tenant. Pay fields can lack currency.",
  },
  gem: {
    label: "Gem",
    how: "public board API",
    endpoint: "api.gem.com/job_board/v0/<token>/job_posts/",
    keyless: true,
    perPosting: false,
    date: "first_published_at",
    precision: "time",
    pay: null,
    remote: "location_type",
    notes:
      "The API names no employer, so the reader takes it from the board page's title. A closed posting's page still answers 200, so `verify_jobs` asks the API, which answers 404.",
  },
  apple: {
    label: "Apple",
    how: "paged careers API",
    endpoint: "jobs.apple.com/api/v1/search (POST, newest first)",
    keyless: true,
    perPosting: false,
    date: "postDateInGMT",
    precision: "time",
    pay: null,
    remote: "homeOffice",
    notes:
      "The search requires a CSRF token and session cookies from the same session. This reader covers one employer.",
  },
};
