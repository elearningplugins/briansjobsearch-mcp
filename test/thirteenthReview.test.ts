import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { setDnsLookupForTests } from "../src/core/safeUrl.js";
import { enrich } from "../src/enrich/index.js";
import { extractSalary } from "../src/enrich/salary.js";

/** Findings from an end-user review of 0.4.22 mid-sweep: an hourly range lost to a "Perks:" heading, Jobvite's share sentence used as the title, and perks spent on something or paid for referrals read as pay. */

const realFetch = globalThis.fetch;
setDnsLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a benefit word that heads the next section does not make the figure before it a benefit", () => {
  assert.equal(extractSalary("Compensation: $30-50/hour Perks: free lunch"), "$30-50/hour");
  assert.equal(extractSalary("$60/hour Benefits: health"), "$60/hour");
  assert.equal(extractSalary("Perks: €60/month Lifestyle allowance"), "");
});

test("a figure spent on something, or paid for a referral, is a perk", () => {
  assert.equal(extractSalary("$75 per month for wellness"), "");
  assert.equal(extractSalary("We offer $75 per month for your phone"), "");
  assert.equal(extractSalary("$500 - $1,000 referral bonus"), "");
  assert.equal(extractSalary("$100,000 - $120,000 for this role"), "$100,000 - $120,000");
  assert.equal(extractSalary("$25/hour for the first 90 days"), "$25/hour");
  assert.equal(extractSalary("Base pay range $84,640 - $105,800 Target Bonus Percentage 12.5%"), "$84,640 - $105,800");
});

test("Jobvite's 'is looking for' share title gives the role as the title and the employer as the company", async () => {
  globalThis.fetch = (async () =>
    new Response(
      '<title>Ziff Davis Careers - Senior Software Engineer (Remote)</title><meta property="og:site_name" content="Ziff Davis Careers"><meta property="og:title" content="TDS Gift Cards is looking for Senior Software Engineer (Remote).">',
    )) as typeof fetch;
  const job = await enrich({
    url: "https://jobs.jobvite.com/ziffdavis/job/oGkaBfwv",
    title: "",
    snippet: "",
  } as Parameters<typeof enrich>[0]);
  assert.equal(job.title, "Senior Software Engineer (Remote)");
  assert.equal(job.company, "TDS Gift Cards");
});
