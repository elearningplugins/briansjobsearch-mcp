/** Fixture HTML for Embrace Software Inc. on Zoho Recruit — no live network. */
import { urlOf } from "./urlOf.js";

export const EMBRACE_SENIOR_QA_ID = "720166000044120234";
/** Recent enough for tests that exercise a 14-day filter, independent of the calendar date. */
export const EMBRACE_DATE_OPENED = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

function htmlEncodeJson(value: unknown): string {
  return JSON.stringify(value).replace(/"/g, "&#34;");
}

function zohoListJob(id: string, title: string, remote = false) {
  return {
    Client_Name: "Embrace Software Inc.",
    Posting_Title: title,
    id,
    Publish: true,
    Remote_Job: remote,
    City: "",
    Country: "",
  };
}

/** Careers portal page with `input#jobs` — enough rows to satisfy live assertions. */
export function embraceCareersHtml(jobCount = 23): string {
  const jobs = [
    zohoListJob(EMBRACE_SENIOR_QA_ID, "Senior QA Automation Engineer", true),
    ...Array.from({ length: Math.max(0, jobCount - 1) }, (_, i) =>
      zohoListJob(`fixture-${i + 1}`, `Engineer ${i + 1}`),
    ),
  ];
  return [
    "<html><body>",
    `<input value="${htmlEncodeJson(jobs)}" id="jobs">`,
    "&#34;company_name&#34;:&#34;Embrace Software Inc.&#34;",
    "</body></html>",
  ].join("");
}

/** Detail page with Date_Opened and a title the enrich path can read. */
export function embraceDetailHtml(dateOpened = EMBRACE_DATE_OPENED): string {
  const escapedDate = dateOpened.replace(/-/g, "\\-");
  return [
    "<html><head>",
    '<meta property="og:title" content="Senior QA Automation Engineer">',
    "</head><body>",
    `Date_Opened\\x22:\\x22${escapedDate}\\x22,`,
    "&#34;Posting_Title&#34;:&#34;Senior QA Automation Engineer&#34;",
    "</body></html>",
  ].join("");
}

/** Stub fetch for Embrace Zoho Careers + detail pages; returns the previous fetch. */
export function stubEmbraceZoho(opts: { jobCount?: number; dateOpened?: string } = {}): typeof fetch {
  const careers = embraceCareersHtml(opts.jobCount ?? 23);
  const detail = embraceDetailHtml(opts.dateOpened ?? EMBRACE_DATE_OPENED);
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes("embracesoftwareinc.zohorecruit.com/jobs/Careers")) {
      return { ok: true, status: 200, url, text: async () => careers, json: async () => ({}) } as Response;
    }
    if (url.includes("embracesoftwareinc.zohorecruit.com/jobs/careers/")) {
      return { ok: true, status: 200, url, text: async () => detail, json: async () => ({}) } as Response;
    }
    return { ok: false, status: 404, url, text: async () => "", json: async () => ({}) } as Response;
  }) as typeof fetch;
  return previous;
}
