import test from "node:test";
import assert from "node:assert/strict";

import { employerName, companyFromAtsUrl, stripCompanyPrefix } from "../src/enrich/page.js";

// Some platforms put their own brand where the employer belongs. Rippling
// serves og:site_name "Rippling Recruiting"; Paylocity states nothing, so the
// hostname fallback produced the company name "recruiting". Both reached reports
// as the employer — worse than saying nothing, because a reader cannot tell.

test("the ATS vendor's own brand is never the employer", () => {
  const url = "https://ats.rippling.com/planhub-inc/jobs/77411a0d";
  assert.equal(employerName(url, undefined, "Rippling Recruiting", ""), "Planhub Inc");
});

test("a hostname that means nothing does not become a company", () => {
  const url = "https://recruiting.paylocity.com/recruiting/jobs/Details/4340349/DCM-SERVICES-LLC/QA-Engineer";
  assert.equal(employerName(url, undefined, undefined, ""), "DCM SERVICES LLC");
});

test("schema.org hiringOrganization still wins when present", () => {
  const url = "https://ats.rippling.com/planhub-inc/jobs/1";
  assert.equal(employerName(url, "PlanHub, Inc.", "Rippling Recruiting", ""), "PlanHub, Inc.");
});

test("the title tag is used when the URL carries no name", () => {
  const url = "https://recruiting.paylocity.com/Recruiting/Jobs/Details/4360823";
  assert.equal(
    employerName(url, undefined, undefined, "<title>Post Acute Analytics, Inc. - Senior SWE</title>"),
    "Post Acute Analytics, Inc.",
  );
});

test("the URL yields the employer on the platforms that hide it", () => {
  assert.equal(
    companyFromAtsUrl("https://recruiting.paylocity.com/recruiting/jobs/Details/4340349/DCM-SERVICES-LLC/QA-Engineer"),
    "DCM SERVICES LLC",
  );
  assert.equal(companyFromAtsUrl("https://ats.rippling.com/planhub-inc/jobs/1"), "Planhub Inc");
  // A slug beginning with a digit cannot be title-cased into its real form, so
  // the URL gives "10pearls"; the page's own title supplies "10Pearls".
  assert.equal(companyFromAtsUrl("https://10pearls.applytojob.com/apply/x/y"), "10pearls");
  assert.equal(companyFromAtsUrl("https://job-boards.greenhouse.io/altevarcm/jobs/1"), null);
});

test("a company prefix is dropped from the job title", () => {
  assert.equal(stripCompanyPrefix("DCM SERVICES LLC - QA Engineer", "DCM SERVICES LLC"), "QA Engineer");
  assert.equal(stripCompanyPrefix("Acme: Senior SDET", "Acme"), "Senior SDET");
});

test("a title that is only the company is left alone", () => {
  // Emptying the title would be worse than repeating the company.
  assert.equal(stripCompanyPrefix("Acme", "Acme"), "Acme");
  assert.equal(stripCompanyPrefix("Acme - QA", "Acme"), "Acme - QA");
  assert.equal(stripCompanyPrefix("Senior QA Engineer", "Acme"), "Senior QA Engineer");
});
