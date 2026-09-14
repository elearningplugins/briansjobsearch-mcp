import test from "node:test";
import assert from "node:assert/strict";

import { extractSalary, diagnoseSalary } from "../src/enrich/salary.js";

test("plain annual ranges", () => {
  assert.equal(extractSalary("The range is $135,000-$170,000 per year."), "$135,000-$170,000 per year");
  assert.equal(extractSalary("Base pay: $114,486–$163,552"), "$114,486–$163,552");
  assert.equal(extractSalary("We offer $175,000 to $210,000"), "$175,000 to $210,000");
});

test("k notation", () => {
  assert.equal(extractSalary("Compensation $178K - $205K plus equity"), "$178K - $205K");
  assert.equal(extractSalary("$80K – $95K"), "$80K – $95K");
});

test("non-dollar currencies", () => {
  assert.equal(extractSalary("Salary €70K - €95K"), "€70K - €95K");
  assert.match(extractSalary("Range £55,000 to £70,000"), /£55,000 to £70,000/);
  assert.match(extractSalary("Pay is CAD 90,000 per year"), /90,000 per year/);
});

test("hourly and per-period rates", () => {
  assert.match(extractSalary("Rate: $35 - $42 per hour"), /\$35 - \$42 per hour/);
  assert.match(extractSalary("We pay $8 – $10 per hour"), /\$8 – \$10 per hour/);
  assert.match(extractSalary("$60/hr for this contract"), /\$60\/hr/);
});

test("a lone small figure is not a salary", () => {
  // The guard that stops "$5 application fee" becoming a salary.
  assert.equal(extractSalary("There is a $5 fee"), "");
  assert.equal(extractSalary("Save $20 on your first order"), "");
});

test("a lone large figure is accepted", () => {
  // "annually" is not one of the recognised period suffixes (/yr, per hour …),
  // so the figure is captured without it.
  assert.equal(extractSalary("Salary of $150,000 annually"), "$150,000");
  assert.equal(extractSalary("Base salary $150,000"), "$150,000");
});

test("no money at all yields nothing", () => {
  assert.equal(extractSalary("Competitive salary and great benefits"), "");
  assert.equal(extractSalary(""), "");
  assert.equal(extractSalary(null), "");
});

test("the diagnosis separates 'no pay stated' from 'could not parse'", () => {
  assert.equal(diagnoseSalary("Base is $135,000-$170,000").status, "found");
  assert.equal(diagnoseSalary("Competitive salary, equity, benefits").status, "no_currency_on_page");

  // Money on the page that the pattern will not accept: a real miss worth seeing.
  const unparsed = diagnoseSalary("Equity worth $5 per share at the last round");
  assert.equal(unparsed.status, "currency_present_unparsed");
  assert.ok(unparsed.currencyHits > 0);
  assert.match(unparsed.sample, /\$5 per share/);
});

test("whitespace and newlines in the posting do not break it", () => {
  assert.equal(extractSalary("Pay:\n  $120,000\n  -\n  $140,000\n"), "$120,000 - $140,000");
});

// --- Pay stated without a currency mark -------------------------------------
// Real miss: Novara's "QA Automation Engineer" states "Annual Base Salary Range
// of 100k-110k" and was reported as salary: null, because the extractor
// required a currency symbol.

test("reads a k-range stated with no currency symbol", () => {
  assert.equal(
    extractSalary("Compensation: Annual Base Salary Range of 100k-110k Annual Bonus Opportunity of 10%"),
    "100k-110k",
  );
});

test("reads an uncurrencied comma range and a 'to' range", () => {
  assert.equal(extractSalary("Annual Base Salary Range of 100,000 - 110,000"), "100,000 - 110,000");
  assert.equal(extractSalary("salary range of 100k to 110k per year"), "100k to 110k per year");
});

test("401k is a retirement plan, never four hundred thousand", () => {
  assert.equal(extractSalary("401k with Company match and immediate vesting"), "");
  assert.equal(extractSalary("full benefits including Medical, Dental, Vision, 401k with Company match"), "");
});

test("the word compensation alone does not make nearby numbers pay", () => {
  // Every EEO boilerplate on earth contains this sentence.
  assert.equal(
    extractSalary(
      "our employment practices, including promotion, transfer, and compensation, to all qualified applicants",
    ),
    "",
  );
  assert.equal(extractSalary("We require 5-10 years of experience. Compensation is competitive."), "");
  assert.equal(extractSalary("Our compensation philosophy serves 10-15 people on the team"), "");
});

test("a lone uncurrencied figure is never taken as pay", () => {
  // Only ranges qualify without a currency mark — too much on a job page is a
  // single number sitting near the word salary.
  assert.equal(extractSalary("Competitive salary of 110k"), "");
  assert.equal(extractSalary("salary band 3-5"), "");
});

test("percentages next to pay wording stay out", () => {
  assert.equal(extractSalary("Equity of 0.1-0.5% and a great salary"), "");
});

test("the currency path is unchanged", () => {
  assert.equal(extractSalary("The base salary range is $100,000 - $110,000"), "$100,000 - $110,000");
});

// --- The most salary-like figure, not the first ------------------------------
// Webflow's posting opens with a "$6,000/year" equity line and states the real
// "$212,000-255,000" base range further down. First-match reported six thousand
// dollars for a quarter-million-dollar job.

test("a base range beats an equity or bonus figure that appears earlier", () => {
  assert.equal(
    extractSalary("Compensation: $6,000/year equity refresh. Base salary range $212,000 - $255,000"),
    "$212,000 - $255,000",
  );
  assert.equal(extractSalary("Referral bonus $500. Pay is $35 - 42/hr"), "$35 - 42/hr");
});

test("among several zone ranges the highest is reported", () => {
  assert.equal(
    extractSalary("Zone A: $212,000-255,000 Zone B: $200- $240,000 Zone C: $186,700-224,000"),
    "$212,000-255,000",
  );
});

test("funding rounds are still not salaries", () => {
  assert.equal(extractSalary("A $30M Series A. Salary $150,000 - $180,000"), "$150,000 - $180,000");
  assert.equal(extractSalary("We raised a $30M Series A last year"), "");
});

test("a currency code after the figures is kept", () => {
  // "$158,200 to $217,600 CAD" otherwise reads as US pay, which is worse than
  // reporting no currency at all.
  assert.equal(
    extractSalary(
      "The base annual salary range for this full-time role is $158,200 to $217,600 CAD. This range reflects",
    ),
    "$158,200 to $217,600 CAD",
  );
  assert.equal(extractSalary("$80,000 to $95,000 AUD annually"), "$80,000 to $95,000 AUD");
});

test("a currency named away from the figures is not attached to them", () => {
  assert.equal(extractSalary("We pay in USD and the range is $100,000 to $120,000"), "$100,000 to $120,000");
});

test("a lone currency figure needs pay wording to be read as pay", () => {
  // Adient's automation engineer was reported at $500,000 off a requirement
  // line. Budgets, contract values and fees all outsize a salary on a job
  // page, so a bare amount cannot be taken on its size alone.
  assert.equal(
    extractSalary(
      "Demonstrated experience leading automation capital projects valued at $500,000 or more, including technical scope, supplier management, schedule, budget, commissioning, and acceptance.",
    ),
    "",
  );
  assert.equal(extractSalary("Managed a $2,000,000 annual budget"), "");
  // Wording still lets a genuine lone figure through, and a range or a
  // per-unit figure states its own shape and never needed the wording.
  assert.equal(extractSalary("Base salary: $185,000"), "$185,000");
  assert.equal(extractSalary("The rate of pay is $52.50 per hour"), "$52.50 per hour");
  assert.equal(extractSalary("$45/hour"), "$45/hour");
  assert.equal(extractSalary("$120,000 - $150,000"), "$120,000 - $150,000");
});

test("an invalid large figure does not hide a later genuine salary", () => {
  assert.equal(extractSalary("Managed a $2,000,000 annual budget. Base salary: $185,000."), "$185,000");
  assert.equal(extractSalary("Project value: $500,000. Compensation is 120,000 - 150,000."), "120,000 - 150,000");
});

test("a currency stated beside the figures is kept, wherever it sits", () => {
  // Seven salaries on one report printed as bare numbers and read as dollars.
  // Every one of them was European, and all but one stated its currency right
  // against the figures — the code just never looked on this path.
  assert.equal(
    extractSalary("Salary: - If you join us as a full-time employee: 16,500 - 22,500 PLN gross/month"),
    "16,500 - 22,500 PLN",
  );
  assert.equal(extractSalary("Salary range Gross salary from 3600 – 6000 EUR/Month"), "3600 – 6000 EUR");
  // Baker Hughes puts the code in front, which needs it in the currency list.
  assert.equal(
    extractSalary("The initial pay range for this position will be PLN 146,000 To 270,000."),
    "PLN 146,000 To 270,000",
  );
  assert.equal(
    extractSalary("Compensation: INR 1,800,000 - 2,400,000 per annum"),
    "INR 1,800,000 - 2,400,000 per annum",
  );
});

test("a wider currency list does not make non-pay figures into pay", () => {
  // The list grew from six codes to fifty, so the guards matter more, not less.
  assert.equal(extractSalary("Our Series B raised PLN 200,000,000 last year"), "");
  assert.equal(extractSalary("We serve 250,000 EUR-denominated accounts"), "");
  // A currency named elsewhere on the page is not attached to a figure.
  assert.equal(
    extractSalary("The base salary range is $120,000 - $150,000. Our Warsaw office bills in PLN."),
    "$120,000 - $150,000",
  );
});

test("a currency code inside a word is not a currency", () => {
  // Widening the code list turned "years 6-8" into ARS 6-8 — an experience
  // range reported as Argentine pesos. Symbols never collide with English this
  // way, which is why the boundaries only started mattering here.
  assert.equal(extractSalary("Requires 6-8 years of experience in test automation"), "");
  assert.equal(extractSalary("You have 5-10 years and strong compensation expectations"), "");
  // The codes still work where they are actually words on their own.
  assert.equal(extractSalary("Salary: 55,000 - 70,000 CHF per year"), "55,000 - 70,000 CHF");
});
