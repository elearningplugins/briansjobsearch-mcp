import test from "node:test";
import assert from "node:assert/strict";

import { salaryFromLd, isRemote } from "../src/enrich/page.js";

// The 35 platforms without a board API silently reported no salary even when the
// posting stated one plainly. enrichPage fetched the whole page, stripped it to
// bodyText, kept a 400-character snippet and threw bodyText away — then salary
// was extracted from that snippet. Pay is normally stated at the foot of a
// posting, so the snippet almost never reached it.

test("reads a schema.org salary range", () => {
  assert.equal(
    salaryFromLd({
      "@type": "MonetaryAmount",
      currency: "USD",
      value: { "@type": "QuantitativeValue", minValue: 110000, maxValue: 150000, unitText: "YEAR" },
    }),
    "$110,000 - $150,000",
  );
});

test("carries the period through for non-annual pay", () => {
  assert.equal(
    salaryFromLd({ currency: "USD", value: { minValue: 35, maxValue: 42, unitText: "HOUR" } }),
    "$35 - $42/hr",
  );
});

test("uses the stated currency rather than assuming dollars", () => {
  assert.equal(
    salaryFromLd({ currency: "GBP", value: { minValue: 72177, maxValue: 86612, unitText: "YEAR" } }),
    "£72,177 - £86,612",
  );
  assert.match(salaryFromLd({ currency: "SEK", value: { minValue: 600000, maxValue: 700000 } }) ?? "", /^SEK /);
});

test("a single stated figure is kept when it is pay-sized", () => {
  assert.equal(salaryFromLd({ currency: "USD", value: { value: 135000, unitText: "YEAR" } }), "$135,000");
});

test("placeholder zeros and tiny values are not pay", () => {
  // schema.org templates emit 0 and 1 as filler more often than one would hope.
  assert.equal(salaryFromLd({ currency: "USD", value: { value: 0 } }), null);
  assert.equal(salaryFromLd({ currency: "USD", value: { value: 1 } }), null);
});

test("malformed or absent baseSalary is not an error", () => {
  assert.equal(salaryFromLd(null), null);
  assert.equal(salaryFromLd(undefined), null);
  assert.equal(salaryFromLd("nonsense"), null);
  assert.equal(salaryFromLd({}), null);
});

// --- Remote detection --------------------------------------------------------
// TELECOMMUTE is schema.org's own word for remote and contains no "remote"
// substring. Matching on the word alone marked HomeTeams' "Remote (Work from
// Home)" posting as onsite, which would have filtered it out of a remote search.

test("schema.org TELECOMMUTE means remote, whatever the city says", () => {
  assert.equal(isRemote("TELECOMMUTE", "Las Vegas, Nevada, United States", "Senior QA Engineer"), true);
});

test("the usual English phrasings still count", () => {
  assert.equal(isRemote(undefined, "Remote - United States", "QA Engineer"), true);
  assert.equal(isRemote(undefined, "Austin, TX", "Work From Home QA Analyst"), true);
  assert.equal(isRemote("", "Anywhere in the World", "QA Engineer"), true);
});

test("an onsite posting is not talked into being remote", () => {
  assert.equal(isRemote(undefined, "Torrance, California, United States", "Quality Engineer"), false);
  // "Remotely operated vehicle" is not a remote job.
  assert.equal(isRemote(undefined, "Remotely operated vehicle base, TX", "ROV Technician"), false);
});
