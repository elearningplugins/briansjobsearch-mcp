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
